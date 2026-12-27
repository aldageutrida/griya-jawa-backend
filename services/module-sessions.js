async function getActiveSessionDeviceIds(supabase, { moduleName, moduleUserId, deviceId }) {
  let query = supabase
    .from('user_login_history_griya')
    .select('device_id, account:user_module_accounts_griya!inner(module_name, module_user_id)')
    .eq('status', 'active')
    .eq('account.module_name', moduleName)
    .eq('account.module_user_id', moduleUserId);

  if (deviceId) query = query.eq('device_id', deviceId);

  const { data, error } = await query;
  if (error) throw error;

  const deviceIds = (data || [])
    .map((session) => session.device_id)
    .filter((id) => typeof id === 'string' && id.length > 0);

  return [...new Set(deviceIds)];
}

module.exports = { getActiveSessionDeviceIds };