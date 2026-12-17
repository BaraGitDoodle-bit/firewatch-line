/** CSS dashboard (disajikan dari /assets/app.css supaya CSP bisa `style-src 'self'`). Mobile-first, 360px. */
export const CSS = `
:root{--bg:#f6f5f2;--card:#fff;--ink:#1b1b1b;--muted:#6b6b6b;--line:#e3e0da;--accent:#e4572e;
--ok:#2f7d32;--ok-bg:#e6f2e6;--bad:#c62828;--bad-bg:#fbe9e7;--warn:#9a5b00;--warn-bg:#fff3e0}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:12px 14px 48px}
a{color:inherit}
h1{font-size:1.35rem;margin:.6rem 0}
h2{font-size:1.05rem;margin:1.4rem 0 .5rem}
.top{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:var(--ink);color:#fff}
.brand{font-weight:700;text-decoration:none;letter-spacing:.02em}.brand span{color:var(--accent)}
.row{display:flex;align-items:center}.between{justify-content:space-between}.gap{gap:10px}.wrap{flex-wrap:wrap}
.stack{display:flex;flex-direction:column;gap:12px}
.card{display:block;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:10px 0;text-decoration:none}
.card.narrow{max-width:380px;margin:40px auto}
.card.alert{border-color:var(--bad);box-shadow:0 0 0 2px var(--bad-bg)}
.card.slim{padding:8px 12px}
.permit .row{gap:8px;flex-wrap:wrap}
.small{font-size:.85rem}.muted{color:var(--muted)}.mono{font-family:ui-monospace,monospace;word-break:break-all}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:.78rem;font-weight:600;white-space:nowrap}
.badge.ok{background:var(--ok-bg);color:var(--ok)}.badge.bad{background:var(--bad-bg);color:var(--bad)}
.badge.warn{background:var(--warn-bg);color:var(--warn)}.badge.muted{background:#eee;color:var(--muted)}
.banner{margin-top:8px;padding:6px 10px;border-radius:6px;font-weight:600;font-size:.85rem}
.banner.bad{background:var(--bad-bg);color:var(--bad)}
.btn{display:inline-block;background:var(--accent);color:#fff;border:0;border-radius:8px;padding:10px 14px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn.small{padding:4px 10px;font-size:.8rem}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.btn.danger{color:var(--bad)}
button.link{background:none;border:0;color:#fff;font:inherit;cursor:pointer;text-decoration:underline}
label{display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:.9rem;flex:1}
label.check{flex-direction:row;align-items:flex-start;font-weight:400}
fieldset{border:1px solid var(--line);border-radius:8px;display:flex;flex-direction:column;gap:8px;padding:8px 10px}
legend{font-weight:600;font-size:.9rem;padding:0 4px}
input,select{font:inherit;padding:9px 10px;border:1px solid #cfcac2;border-radius:8px;background:#fff;width:100%}
input[type=checkbox]{width:auto;margin-top:3px}
.error{color:var(--bad);background:var(--bad-bg);border-radius:8px;padding:8px 12px 8px 26px;margin:0}
dl.info{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:8px 0 14px;font-size:.9rem}
dl.info dt{color:var(--muted)}dl.info dd{margin:0}
ul.list{list-style:none;padding:0;margin:0}ul.list li{padding:8px 0;border-bottom:1px solid var(--line);gap:8px;flex-wrap:wrap}
details.check{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:8px 0;padding:8px 12px}
details.check summary{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;cursor:pointer}
ol.turns{list-style:none;padding:0;margin:8px 0 0}ol.turns li{display:flex;gap:8px;padding:4px 0;border-top:1px dashed var(--line);font-size:.88rem}
ol.turns .who{min-width:62px;font-weight:600;color:var(--muted)}ol.turns li.watcher .who{color:var(--accent)}
ol.turns li.system{color:var(--muted)}
form{margin:0}.row.wrap{align-items:stretch}.row.wrap>form,.row.wrap>a{display:flex}
table{width:100%;border-collapse:collapse;margin:6px 0;font-size:.85rem}
@media screen and (max-width:640px){.report table{display:block;overflow-x:auto;max-width:100%}}
th,td{border-bottom:1px solid var(--line);padding:5px 6px;text-align:left;vertical-align:top}
.report{background:#fff;padding:14px;border-radius:10px;border:1px solid var(--line)}
.report h3{font-size:.92rem;margin:.9rem 0 .2rem}.transcript{break-inside:avoid}
.report ol.turns li{flex-direction:column;gap:0}.report ol.turns .who{min-width:0;font-size:.78rem}
@media screen and (max-width:640px){
 .report table.audit{display:table}
 .report table.audit tr{display:grid;grid-template-columns:3.2em 1fr;border-bottom:1px solid var(--line)}
 .report table.audit td{border:0;padding:3px 4px}
 .report table.audit td.mono{grid-column:1/-1;padding-top:0;color:var(--muted)}
}
@media print{.top,.no-print,form{display:none!important}body{background:#fff}main{max-width:none;padding:0}.report{border:0;padding:0}
details.check{break-inside:avoid}}
`;
