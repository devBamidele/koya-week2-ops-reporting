// Builds the crash email in the dashboard's look. Reads the crash details from Settings (the Error Trigger's data).
const ex = $('Settings').first().json.execution || {};
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const F = "font-family:'Public Sans',Arial,Helvetica,sans-serif;";
const when = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const how = ex.mode === 'webhook' ? 'from the dashboard' : ex.mode === 'manual' ? 'run by hand in n8n' : 'daily 06:00 run';
const step = ex.lastNodeExecuted || 'unknown';
const error = (ex.error && ex.error.message) || 'no message';
const url = ex.url || '';

const section = (title, inner) => `<tr><td style="padding:0 32px 22px;">
  <div style="${F}font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#46566A;padding-bottom:8px;border-bottom:1px solid #C5D1D9;">${title}</div>
  <div style="${F}font-size:15px;line-height:1.55;color:#14202B;padding-top:10px;">${inner}</div></td></tr>`;

const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#EEF2F0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F0;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FAFBF8;border:1px solid #C5D1D9;">
  <tr><td style="background:#14202B;padding:20px 32px;"><div style="${F}font-size:12px;font-weight:700;letter-spacing:.12em;color:#D6E6EE;">KOYA TALENT · OPERATIONS BULLETIN</div></td></tr>
  <tr><td style="background:#FBEAF3;padding:22px 32px;border-bottom:1px solid #C5D1D9;">
    <span style="${F}display:inline-block;background:#B5126F;color:#FFFFFF;font-size:11px;font-weight:700;letter-spacing:.1em;padding:4px 8px;">UPDATE STOPPED</span>
    <div style="${F}font-size:22px;font-weight:700;color:#14202B;line-height:1.3;padding-top:10px;">The update stopped and did not finish.</div>
    <div style="${F}font-size:14px;color:#46566A;padding-top:6px;">Update: ${esc(when)} · ${esc(how)}</div>
  </td></tr>
  <tr><td style="height:24px;line-height:24px;">&nbsp;</td></tr>
  ${section('Dashboard shows', 'The last complete report, unchanged.')}
  ${section('Where it stopped', `${esc(step)}: <span style="color:#B5126F;">${esc(error)}</span>`)}
  ${section('What to do', 'Open the run details, fix the cause, then run it again. Otherwise the 06:00 run retries on its own.')}
  ${url ? `<tr><td style="padding:0 32px 28px;"><a href="${esc(url)}" style="${F}display:inline-block;background:#14202B;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:700;padding:12px 22px;">Open the run details</a></td></tr>` : ''}
</table></td></tr></table></body></html>`;

return [{ json: { html } }];
