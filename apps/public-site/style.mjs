// Brand tokens follow the ERP's central names. Saved platform branding colors
// override them at render time; these are the logo-derived defaults.
export const css=`
:root{--jos-logo-plum:#5B1B6B;--jos-logo-cyan:#0088CC;--jos-connector:linear-gradient(135deg,var(--jos-logo-cyan),var(--jos-logo-plum));
--site-bg:#F4F7FB;--site-card:#FFFFFF;--site-text:#10233F;--site-muted:#516079;--site-border:#E2E8F0;--site-nav:#FFFFFF;--site-shadow:0 10px 30px rgba(16,35,63,.08);
color-scheme:light;font:16px/1.6 "Hind Siliguri","Noto Sans Bengali",system-ui,-apple-system,"Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){:root{--site-bg:#0D1A2D;--site-card:#13294B;--site-text:#EEF3FA;--site-muted:#A9B7CC;--site-border:#24406A;--site-nav:#10233F;--site-shadow:0 10px 30px rgba(0,0,0,.35);color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--site-bg);color:var(--site-text)}
a{color:var(--jos-logo-cyan)}img{max-width:100%}
.wrap{max-width:1160px;margin:0 auto;padding:0 20px}
.skip{position:absolute;left:-999px}.skip:focus{left:12px;top:12px;background:var(--site-card);padding:8px;z-index:9}
header.site{position:sticky;top:0;z-index:5;background:var(--site-nav);border-bottom:1px solid var(--site-border)}
header.site .wrap{display:flex;align-items:center;gap:18px;min-height:68px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.2rem;color:var(--site-text);text-decoration:none}
.brand img{height:38px;width:auto}
nav.main{display:flex;gap:16px;flex-wrap:wrap;margin-left:auto;align-items:center}
nav.main a{color:var(--site-text);text-decoration:none;font-weight:500}
nav.main a[aria-current=page]{color:var(--jos-logo-cyan)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 20px;border-radius:12px;border:0;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;
 color:#fff;background:var(--jos-connector);box-shadow:0 4px 0 rgba(16,35,63,.28),0 8px 18px rgba(91,27,107,.25);transition:transform .08s,box-shadow .08s}
.btn:hover{transform:translateY(-1px)}.btn:active{transform:translateY(3px);box-shadow:0 1px 0 rgba(16,35,63,.28),0 3px 8px rgba(91,27,107,.2)}
.btn.ghost{background:var(--site-card);color:var(--site-text);border:1px solid var(--site-border);box-shadow:0 4px 0 var(--site-border)}
nav.main .btn{color:#fff}nav.main .btn.ghost{color:var(--site-text)}
.btn:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid var(--jos-logo-cyan);outline-offset:2px}
.hero{background:var(--jos-connector);color:#fff;padding:72px 0}
.hero h1{font-size:clamp(1.9rem,4.5vw,3rem);line-height:1.2;margin:0 0 16px;max-width:760px}
.hero p{font-size:1.15rem;max-width:680px;margin:0 0 28px;opacity:.95}
.hero .btn{background:#fff;color:var(--jos-logo-plum)}.hero .btn.ghost{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.7);box-shadow:0 4px 0 rgba(0,0,0,.18)}
.actions{display:flex;gap:14px;flex-wrap:wrap}.actions.center{justify-content:center}
section.block{padding:56px 0}section.block h2{font-size:1.7rem;margin:0 0 24px}
.grid{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(250px,1fr))}
.card{background:var(--site-card);border:1px solid var(--site-border);border-radius:14px;padding:22px;box-shadow:var(--site-shadow)}
.card h3{margin:0 0 8px;font-size:1.2rem}.card p{margin:0 0 14px;color:var(--site-muted)}
.card .links{display:flex;gap:12px;flex-wrap:wrap}
.feature{display:flex;gap:12px;align-items:flex-start}.feature::before{content:"";flex:0 0 12px;height:12px;margin-top:7px;border-radius:50%;background:var(--jos-connector)}
.steps{counter-reset:step}.steps .card::before{counter-increment:step;content:counter(step);display:inline-grid;place-items:center;width:36px;height:36px;border-radius:50%;background:var(--jos-connector);color:#fff;font-weight:700;margin-bottom:10px}
.cta{background:var(--site-card);border-top:1px solid var(--site-border);border-bottom:1px solid var(--site-border);text-align:center}
.price{font-size:1.9rem;font-weight:700;margin:6px 0}.price small{font-size:.95rem;font-weight:500;color:var(--site-muted)}
.plan ul{padding-left:18px;color:var(--site-muted);margin:0 0 16px}
form.reg{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
form.reg .full{grid-column:1/-1}
label{display:grid;gap:6px;font-weight:600}label small{font-weight:400;color:var(--site-muted)}
input,select,textarea{font:inherit;padding:11px 12px;border:1px solid var(--site-border);border-radius:10px;background:var(--site-bg);color:var(--site-text);width:100%}
textarea{min-height:100px}
.check{display:flex;gap:10px;align-items:flex-start;font-weight:500}.check input{width:auto;margin-top:5px}
.hp{position:absolute;left:-5000px;width:1px;height:1px;overflow:hidden}
.alert{border-radius:12px;padding:14px 16px;border:1px solid #E5484D;background:rgba(229,72,77,.08);margin-bottom:18px}
.alert ul{margin:6px 0 0;padding-left:20px}
.ref{font-size:1.6rem;font-weight:700;letter-spacing:.06em;color:var(--jos-logo-plum)}
@media (prefers-color-scheme:dark){.ref{color:var(--jos-logo-cyan)}}
footer.site{padding:36px 0;color:var(--site-muted);border-top:1px solid var(--site-border)}
footer.site .wrap{display:flex;gap:24px;flex-wrap:wrap;justify-content:space-between}
@media (max-width:720px){nav.main{margin-left:0;width:100%;gap:12px}.hero{padding:48px 0}section.block{padding:40px 0}}
`;
