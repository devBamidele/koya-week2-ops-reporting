// Decides which periods to build, and refuses bad or excessive dashboard requests.
const S = $('Settings').first().json;
const ctx = $('Get Run Context').first().json;
const settings = { referenceDate: S.reference_date, dataStart: S.data_start };

// Dashboard requests must come from a signed-in, approved viewer (checked by the Check Viewer node).
if ((S.trigger === 'refresh' || S.trigger === 'custom') && S.viewer_ok !== true) {
  return [{ json: { ok: false, http_status: 401, message: 'Please sign in again: your session has ended or this account is not approved.', periods: [] } }];
}

if (S.trigger === 'custom') {
  try {
    buildPeriod('custom', settings, { start: S.custom_start, end: S.custom_end });
  } catch (e) {
    return [{ json: { ok: false, http_status: 400, message: e.message, periods: [] } }];
  }
  const limit = Number(S.max_custom_reports_per_hour) || 20;
  if (Number(ctx.custom_reports_last_hour) >= limit) {
    return [{ json: { ok: false, http_status: 429, message: `Limit of ${limit} custom reports per hour reached. Please try again later.`, periods: [] } }];
  }
  return [{ json: { ok: true, periods: ['custom'] } }];
}
return [{ json: { ok: true, periods: ['last_30', 'last_90', 'ytd'] } }];
