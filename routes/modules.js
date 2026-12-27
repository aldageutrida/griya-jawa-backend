const express = require('express');

function createModulesRouter(supabase) {
  const router = express.Router();

  router.get('/modules', async (_req, res) => {
    try {
      const { data, error } = await supabase
        .from('modules')
        .select('id, name, display_name, is_active, created_at, updated_at')
        .eq('is_active', true)
        .order('display_name', { ascending: true });

      if (error) throw error;

      return res.status(200).json({
        success: true,
        message: 'Berhasil mengambil daftar modul',
        total_modules: data.length,
        data
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ success: false, message: 'Gagal mengambil daftar modul.' });
    }
  });

  return router;
}

module.exports = createModulesRouter;