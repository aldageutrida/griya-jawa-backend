// Fungsi untuk memanggil library yang sudah di-install
require('dotenv').config();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const JWT_SECRET = 'KUNCI_RAHASIA_SUPER_APP';

// Fungsi Untuk Menginisialisasi Express
const app = express();
app.use(cors());
app.use(express.json());

// Fungsi untuk menghubungkan ke Supabase (menggunakan Service Role Key untuk bypass RLS)
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// Endpoint Dasar (untuk mencoba server jalan)
app.get('/', (req, res) => {
  res.json({ message: 'API Griya Jawa III Berjalan!' });
});

// ENDPOINT: KIRIM NOTIFIKASI (POST /api/send-notification)

app.post('/api/send-notification', async (req, res) => {
  try {
    // TAMBAHAN: Kita terima module_name dari Postman/backend lain
    const { target_user_id, module_name, title, body } = req.body;

        // Validasi input (module_name sekarang wajib)
    if (!target_user_id || !module_name || !title || !body) {
      return res.status(400).json({ error: 'target_user_id, module_name, title, dan body wajib diisi!' });
    }

    // Menyimpan ke tabel notifications (tambahkan module_name)
    const { data: notifData, error: notifError } = await supabase
      .from('notifications')
      .insert([{ target_user_id, module_name, title, body }])
      .select();

    if (notifError) throw notifError;

    // Ambil FCM Token dari tabel device_tokens sesuai modulnya
    const { data: tokens, error: tokenError } = await supabase
      .from('device_tokens')
      .select('fcm_token, module_name')
      .eq('module_user_id', target_user_id)
      .eq('module_name', module_name); // <-- Filter berdasarkan modul

    if (tokenError) throw tokenError;

    res.status(200).json({
      message: `Notifikasi untuk modul ${module_name} berhasil disimpan!`,
      data: notifData[0],
      fcm_tokens_found: tokens.length,
      tokens: tokens
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// ENDPOINT: AMBIL NOTIFIKASI (GET /api/notifications)

app.get('/api/notifications', async (req, res) => {
  try {
    const { module_name, target_user_id } = req.query;

    if (!module_name) {
      return res.status(400).json({ error: 'Parameter module_name wajib diisi! (contoh: global, warung_jati)' });
    }

    // Siapkan query dasar
    let query = supabase
      .from('notifications')
      .select('*')
      .eq('module_name', module_name)
      .order('created_at', { ascending: false });

    // LOGIKA PUBLIC vs PRIVATE
    const publicModules = ['global', 'warung_jati'];

    if (!publicModules.includes(module_name)) {
      // JIKA PRIVATE: Wajib ada target_user_id (user harus login)
      if (!target_user_id) {
        return res.status(401).json({ error: `Modul ${module_name} bersifat private. target_user_id wajib dikirim (harus login).` });
      }
      // Filter hanya notif untuk user ini
      query = query.eq('target_user_id', target_user_id);
    }
    // Eksekusi query
    const { data, error } = await query;
    if (error) throw error;

    res.status(200).json({
      message: `Berhasil mengambil notifikasi untuk modul ${module_name}`,
      total: data.length,
      data: data
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

//  ENDPOINT: AMBIL DAFTAR MODUL (GET /api/modules)

app.get('/api/modules', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('app_modules')
      .select('*')
      .eq('is_active', true);

    if (error) throw error;

    res.status(200).json({
      message: 'Berhasil mengambil daftar modul',
      total_modules: data.length,
      data: data
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
});

// ENDPOINT: REGISTER USER BARU (POST /api/register)
app.post('/api/register', async (req, res) => {
    const { email, password, full_name } = req.body;

    // Validasi input wajib
    if (!email || !password || !full_name) {
        return res.status(400).json({ message: "Email, password, dan nama lengkap wajib diisi!" });
    }

    try {
        // 1. Cek apakah email sudah terdaftar di tabel 'users'
        const { data: existingUser } = await supabase
            .from('users')
            .select('id')
            .eq('email', email)
            .single();

        if (existingUser) {
            return res.status(400).json({ message: "Email sudah terdaftar!" });
        }

        // 2. Hash password menggunakan bcryptjs agar aman
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 3. Simpan user baru ke database Supabase tabel 'users'
        const { data: newUser, error } = await supabase
            .from('users')
            .insert([
                {
                    email: email,
                    password_hash: hashedPassword,
                    full_name: full_name,
                    user_role: 'customer' // Role default untuk pengguna aplikasi
                }
            ])
            .select()
            .single();

        if (error) throw error;

        // Kirim respon sukses
        res.status(201).json({
            message: "Registrasi berhasil!",
            user: {
                id: newUser.id,
                email: newUser.email,
                full_name: newUser.full_name,
                role: newUser.user_role
            }
        });

    } catch (err) {
        console.error("Error Register:", err);
        res.status(500).json({ message: "Terjadi kesalahan server", error: err.message });
    }
});

// ENDPOINT: LOGIN USER (POST /api/login)
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ message: "Email dan password wajib diisi!" });
    }

    try {
        // Cari user berdasarkan email di tabel 'users'
        const { data: user, error } = await supabase
            .from('users')
            .select('*')
            .eq('email', email)
            .single();

        if (error || !user) {
            return res.status(401).json({ message: "Email atau password salah!" });
        }

        // Cocokkan password pakai Bcrypt (karena di DB namanya password_hash)
        const isPasswordValid = await bcrypt.compare(password, user.password_hash);

        if (!isPasswordValid) {
            return res.status(401).json({ message: "Email atau password salah!" });
        }

        // Bikin Token JWT (Menyimpan ID dan ROLE)
        const token = jwt.sign(
            { userId: user.id, role: user.user_role },
            JWT_SECRET,
            { expiresIn: '1d' }
        );

        const { error: historyError } = await supabase
            .from('login_history')
            .insert([{
                user_id: user.id,
                ip_address: req.ip,
                user_agent: req.get('user-agent') || null
            }]);

        if (historyError) throw historyError;

        // Kirim balasan ke aplikasi
        res.status(200).json({
            message: "Login Berhasil!",
            token: token,
            user: {
                id: user.id,
                email: user.email,
                full_name: user.full_name,
                role: user.user_role
            }
        });

    } catch (err) {
        res.status(500).json({ message: "Terjadi kesalahan server", error: err.message });
    }
});

// ENDPOINT: AMBIL RIWAYAT LOGIN USER (GET /api/login-history)
app.get('/api/login-history', async (req, res) => {
    const authorization = req.get('authorization');
    const [scheme, token] = authorization ? authorization.split(' ') : [];

    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ message: 'Token login wajib dikirim!' });
    }

    let userId;
    try {
        const payload = jwt.verify(token, JWT_SECRET);
        userId = payload.userId;
        if (!userId) {
            return res.status(401).json({ message: 'Token login tidak valid!' });
        }
    } catch (err) {
        return res.status(401).json({ message: 'Token login tidak valid!' });
    }

    try {
        const { data, error } = await supabase
            .from('login_history')
            .select('id, logged_in_at, ip_address, user_agent')
            .eq('user_id', String(userId))
            .order('logged_in_at', { ascending: false });

        if (error) throw error;

        res.status(200).json({
            message: 'Berhasil mengambil riwayat login!',
            total: data.length,
            data
        });
    } catch (err) {
        console.error('Error mengambil riwayat login:', err);
        res.status(500).json({ message: 'Terjadi kesalahan server', error: err.message });
    }
});

// JALANKAN SERVER

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server berjalan di http://localhost:${PORT}`);
});