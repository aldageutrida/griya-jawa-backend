import { Hono } from 'jsr:@hono/hono@^4';

export function createModulesRouter(supabase: any) {
  const app = new Hono();

  app.get('/modules', async (c: any) => {
    try {
      const { data, error } = await supabase
        .from('modules')
        .select('id, name, display_name, is_active, created_at, updated_at')
        .eq('is_active', true)
        .order('display_name', { ascending: true });

      if (error) throw error;

      return c.json({
        success: true,
        message: 'Berhasil mengambil daftar modul',
        total_modules: data.length,
        data
      });
    } catch (error) {
      console.error(error);
      return c.json({ success: false, message: 'Gagal mengambil daftar modul.' }, 500);
    }
  });

  return app;
}