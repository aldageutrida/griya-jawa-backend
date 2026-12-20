const express = require('express');

function createModulesRouter(supabase) {
  const router = express.Router();

  router.get('/modules', async (_req, res) => {
    try {
      const { data, error } = await supabase
        .from('app_modules')
        .select('*')
        .eq('is_active', true)
        .eq('is_public', true);

      if (error) throw error;

      return res.status(200).json({
        message: 'Berhasil mengambil daftar modul',
        total_modules: data.length,
        data
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Gagal mengambil daftar modul.' });
    }
  });

  return router;
}

module.exports = createModulesRouter;
