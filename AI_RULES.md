# JupiterBD ERP - Permanent Architecture & Development Policy (AI_RULES)

**CRITICAL DIRECTIVE:** These rules are permanent and immutable for the entire lifecycle of the JupiterBD ERP project. Any AI assistant, developer, or automated tool working on this codebase MUST strictly adhere to these policies. No rule below may be altered, bypassed, or overridden without explicit written authorization from the Project Owner.

- **Skip Mobile/Expo Builds Until Full Web ERP Completion:** Do NOT run any mobile app or Expo web export commands (`npm --prefix mobile...`, `expo export`, `metro`) during web ERP development, CI checks, or Cloudflare production deployments until the entire web ERP is 100% finished and the user explicitly requests the final mobile app build.

## 1. Infrastructure & Backend Management
- **Universal Backend:** Ubuntu/Oracle must serve as the Universal Backend, completely manageable directly from the ERP interface.
- **Zero-SSH Daily Operations:** Day-to-day operations, configurations, and maintenance must NOT require manual Ubuntu SSH access. Everything must be executable via the ERP UI/API.
- **High Availability & Recovery:** The architecture must include built-in **Automatic Failover, Backup, Restore, Update, and Rollback** mechanisms.

## 2. Dynamic Configuration & Security
- **Zero Hardcoding:** Strictly NO hardcoding of IP addresses, Ports, Domains, or ISP details anywhere in the codebase. All network and environment parameters must be dynamically fetched from the database/configuration service.
- **Centralized Control:** Management of SSL Certificates, Credentials, Collectors, and Background Services must be handled entirely from within the ERP.
- **Selectable Protocols:** Communication protocols including **API, API-SSL, SNMP, VPN, and Agent** must remain dynamically selectable per device/tenant from the ERP.
- **Multi-Tenant Isolation:** Strict **Multi-tenant Data Isolation** is mandatory across all database queries, API endpoints, file storage, and background workers.

## 3. Codebase Integrity & Feature Stability
- **No Breaking Changes or Duplication:** Existing functional features must NOT be altered, broken, or duplicated. Always reuse existing services, helpers, and components before writing new ones.
- **Strict QA Gate:** NO update, patch, or feature may be pushed to Production without passing full end-to-end testing.

## 4. Deployment & Client Applications
- **CI/CD Pipeline:** **Cloudflare** (Pages/Workers/Tunnels) must be used as the primary ERP Build and Deployment Pipeline.
- **React Router v7 Imports:** Always import from 'react-router' and use standard Response.json(); never import '@remix-run/cloudflare' or '@remix-run/react'.
- **Dynamic Mobile Control:** The Android App's navigation **Menu, UI themes, and Branding** must be dynamically controllable from the central ERP without requiring app store updates for basic changes.

## 5. Zero-Touch Portable Deployment & Auto-Discovery
- **Ready-to-Run Portable Packaging:** The backend must be packaged as a completely self-contained, portable bundle (Docker/Standalone binary with pre-packaged dependencies) requiring zero manual dependency installation on Ubuntu or any supported OS.
- **Auto IP Detection & Binding:** Upon OS installation, the system must automatically detect the host machine's assigned IP address, bind all services dynamically without manual configuration, and immediately allow full ERP login and operation via `http(s)://<Detected-OS-IP>`.
- **Auto-Connect & Central Sync:** Upon boot, the node must automatically establish a secure outbound connection to the Central ERP Hub for license/tenant verification, telemetry, and zero-downtime auto-updates with built-in rollback.

## Enforcement Note for AI Assistants
- Before generating any code, cross-check your solution against all 14 rules above.
- If a user prompt conflicts with any of these permanent rules, halt code generation and ask for explicit owner override confirmation.

## Compatibility and enforcement
The owner-approved permanent policy above supersedes the former prohibition on external Ubuntu hosts, not the existing data protection, RBAC, payment security or read-only SNMP requirements below. Central control must be authenticated, authorized, tenant-scoped and audited; it does not authorize arbitrary root execution or exposure of credentials. Emergency recovery access may be retained separately from daily operations. Protocol defaults and synthetic test fixtures must not become fixed production connection parameters. Native Android release requires an actual verified signed APK and device acceptance. Repository protections and full exact integrated build checks remain mandatory. Portable deployment applies after installation of the ERP bundle (or an OS image that already includes it). Auto-discovery must handle multiple interfaces, DHCP/IP changes and safe local access without exposing internal databases or management ports. HTTP may bootstrap or redirect to HTTPS; authenticated login and sensitive operations require trusted TLS. Central auto-connect requires securely provisioned, revocable installation identity and authorized tenant enrollment, with no embedded shared credentials. Automatic updates require signed artifacts, version and compatibility checks, backups, health-gated activation and rollback; zero downtime must be validated on supported deployment topologies, and unsupported topologies must not be advertised as zero-downtime. Existing Cloudflare SaaS remains supported; portable adapters require tested feature and data compatibility.

---

# MANDATORY SYSTEM & AI DEVELOPMENT RULES — JUPITERBD ERP

Any AI agent (ChatGPT, Cline, Lovable, Bolt.new, Copilot, Cursor, Windsurf) modifying this repository MUST strictly read and obey every rule below before writing or editing code:

## 1. Zero Data Loss & Non-Destructive Policy (CRITICAL)
- **NEVER** drop, truncate, reset, or overwrite existing database tables (customers, invoices, routers, olts, switches, branches, pops, tariff_packages, roles, staff_users, payment_settlements, system_settings, etc.).
- All database schema updates MUST strictly use CREATE TABLE IF NOT EXISTS, INSERT OR IGNORE, or safe ALTER TABLE ... ADD COLUMN.
- **NEVER** modify, rotate, or break existing active bKash / Nagad Merchant Webhooks, jos-erp-router-agent tokens, or jos-erp-telemetry-heartbeat credentials.

## 2. Anti-Duplication & Clean Codebase Policy (MANDATORY FOR EVERY TASK)
- **Merge & Update, Never Duplicate:** Whenever adding a feature, fixing a bug, or modifying UI/API, ALWAYS update and merge into existing files in place. **NEVER** create duplicate files (such as *-v2.js, *-new.js, *-copy.js, *-old.js, or duplicate API routes).
- **Single Source of Truth:** Reuse existing database tables, helper functions, and core services rather than writing parallel duplicate logic.
- **Auto-Clean Orphaned Code:** Whenever replacing an old component or script with an updated version, remove the obsolete/unused file in the same commit (after verifying nothing else imports it) so the repository stays lightweight and clean without breaking active features.

## 3. 100% Cloudflare Workers / Pages Compatibility
- The primary ERP application runs on Cloudflare Workers / Pages + Cloudflare D1 (SQLite). The owner-approved Universal Backend (Ubuntu/Oracle or another registered host) supports authorized network collection and management under the permanent policy below.
- **DO NOT** install Node.js native TCP/NET packages (such as node-routeros or net-snmp).
- Direct router TCP/TLS connections originating in Cloudflare Workers MUST use Cloudflare's native cloudflare:sockets API or standard fetch() via Cloudflare Tunnel REST API. Registered Universal Backend hosts may use approved native transport adapters with equivalent authentication, network scope and audit protections. Ports are device-configurable.
- Optimize database writes to stay well within Cloudflare D1 limits (use 30s–60s polling intervals instead of aggressive per-second writes).

## 4. Strict MikroTik & Network Architecture
- Keep all MikroTik router logic modularized into 2 core scripts:
  1. pppoe-manager (Create user, Enable/Disable, Change profile, Auto-kick active session).
  2. network-monitor (System health, Active connections, Live interface traffic, Ping telemetry).
- Preserve existing MikroTik connection modes: cloudflare_rest (Tunnel URL), direct_api (conventional default port 8728), and direct_api_ssl (conventional default port 8729). Defaults are not forced bindings; support the selectable protocols and configured ports in the permanent policy.
- All SNMP polling for Routers, OLTs, and Switches MUST strictly remain Read-Only. Routers use SNMP v2c. Switches and OLTs support SNMP v2c and SNMP v3 authPriv for read-only polling. Never execute SNMP write/set commands.

## 5. CCTV-Style FIFO Ring-Buffer Storage Protection
- Preserve the CCTV-style FIFO auto-overwrite triggers (AFTER INSERT) and the 80% (400 MB) storage guard.
- Automatically purge oldest ping_logs, session_logs, bandwidth_graphs, and nat_ipdr_logs as new data arrives so Cloudflare D1 storage never reaches 100%, while keeping all customer, billing, and payment records permanent.

## 6. Multi-Branch, POP, Tariff & RBAC Permissions
- Preserve the Branch -> POP -> Devices (Router / Switch / OLT) hierarchy and Tariff Config (mapping Branch/POP packages to live MikroTik PPPoE Profiles).
- Enforce Role-Based Access Control (RBAC) and Branch/POP data isolation across all UI pages and API endpoints so non-Super-Admin staff can only access their assigned Branch/POP and permitted actions.

## Module-owned settings navigation (permanent owner rule)
- Each ERP module owns its complete configuration inside its own top-level menu. Master Settings is for system-wide, tenant, security, and shared administration, not duplicate module settings.
- For Payments, open the existing provider controls and payment modules directly within /payments; keep legacy settings URLs as compatible redirects. Keep existing authorization, payment vault, D1 data, and routing behavior unchanged.
- Apply this architecture to future module work without removing or moving unrelated existing settings during an unapproved change.

## 7. Payments (Auto & Manual Settlement), Notifications & Portals
- Preserve the standalone Payments module supporting both Auto Settlement (instant webhook activation) and Manual Settlement (admin/manager approval queue) across bKash, Nagad, Rocket, SSLCommerz, Manual Send Money, and Cash.
- Preserve Settings > SMS & WhatsApp dynamic notifications, Reseller Panel (/reseller), Public Quick-Pay (/pay), Customer Portal (/portal), Staff Field Tracking, and External Inventory Sales (for walk-in customers outside regular ISP clients).

## Safety note for implementation
These requirements do not authorize bypassing provider merchant verification, disabling existing safeguards, or modifying customer/router state without an audited, authenticated and verified settlement. Where a capability is absent, keep it disabled until it can be implemented safely.

---

## স্থায়ী কোড সুরক্ষা ও MikroTik RouterOS v7 Policy (অপরিবর্তনীয়)

Owner-approved permanent addition. All previous AI_RULES remain in force.

### ১. অনুমতি ছাড়া কোড পরিবর্তন নিষিদ্ধ (Ask Before Any Code Change)

- ব্যবহারকারীর স্পষ্ট অনুমতি (Explicit Approval) ছাড়া কোনো বিদ্যমান কোড, ফর্ম, বা স্ক্রিপ্ট টেমপ্লেট পরিবর্তন করা যাবে না।
- Obtain explicit owner approval for the specific scope before changing existing source, UI forms, script templates, or their behavior. Approval for one task is not blanket authorization for another task. Read-only inspection, analysis and reporting remain permitted. A bug, automated task, or failed build is not itself permission to modify a frozen template.
- Existing feature, credential, production data, backup/rollback, multi-tenant, authorization and QA safeguards remain mandatory.

### ২. Thin Router, Smart ERP (Set & Forget) এবং Zero-Touch Auto-Discovery

- রাউটারের স্ক্রিপ্ট মাত্র কয়েক সেকেন্ডে ইনস্টল হবে এবং ভবিষ্যতে আর বারবার পরিবর্তন করতে হবে না; সব বিজনেস লজিক, কমান্ড জেনারেশন ও আপডেট ERP ব্যাকএন্ডের ভেতরেই থাকবে।
- রাউটার যোগ করার সময় অ্যাডমিন শুধুমাত্র রাউটারের নাম ও Manual/Default Sync Interval (10s / 15s / 20s / 30s) দেবেন; প্রথম কানেকশনেই রাউটার তার identity, serial-number/software-id, board_name ও routeros_version অটো-সিঙ্ক করবে এবং ERP-তে Serial লক (Auto-Bind) হয়ে যাবে যাতে এক রাউটারের স্ক্রিপ্ট অন্য রাউটারে না চলে।
- ERP must derive endpoints, enrollment tokens and other installation values from trusted tenant configuration. Never embed real IPs, ports, domains, tenant values, tokens or credentials in repository templates.
- The initial authenticated registration must atomically bind a nonempty, verified router serial/software ID to its tenant and router record on the ERP side. Subsequent mismatches must be rejected; an empty expected serial is an enrollment state, not authorization for write operations. Use tenant-scoped, revocable credentials and existing authorized command/acknowledgment mechanisms. No arbitrary remote script execution.
- Router sync intervals do not override the existing D1 storage and write-rate protection rules. Aggregate, deduplicate and rate-limit persistence at the backend; preserve telemetry and existing API/API-SSL, agent, VPN and read-only SNMP modes.

### ৩. সর্বোচ্চ ২টি ফ্রোজেন MikroTik RouterOS v7 স্ক্রিপ্ট টেমপ্লেট (অনুমতি ছাড়া বদলানো যাবে না)

- Only two approved future canonical RouterOS v7 script templates: {{ISP_SLUG}}-erp-pppoe-sync (read/write/test) and {{ISP_SLUG}}-erp-monitor-readonly (read/test). Do not add a third ERP script or duplicate scheduler. Monitoring remains read-only with no router configuration writes.
- The following owner-supplied source is frozen as a documentation reference, including the supplied escape/syntax sequences. No AI may silently repair, rename, replace, or add behavior to these templates. Any correction requires explicit owner approval.
- This policy addition does not authorize removal or replacement of existing live scripts, schedulers, credentials or working endpoints. Coordinate a separately approved, tested migration and rollback before adopting these templates.
- The supplied templates are not yet syntax-tested or runtime-verified on RouterOS v7. Backend routes, serial auto-binding, typed and authorized commands, backup transport, encrypted private storage and restore/rollback must be independently verified before generating an installable script or activating it. Treat exports as sensitive; never expose backup data or tokens. No claim of complete PPPoE write control or monitoring coverage is made by the reference snippets alone.

### স্ক্রিপ্ট ১: {{ISP_SLUG}}-erp-pppoe-sync (Read + Write: PPPoE কন্ট্রোল ও অটো-ব্যাকআপ — policy=read,write,test)

```routeros
{
  :local scriptName "{{ISP_SLUG}}-erp-pppoe-sync";
  :local expectedSerial "{{EXPECTED_SERIAL}}";
  :local endpoint "{{ERP_BASE_URL}}/api/network-ingest/{{ROUTER_ID}}/pppoe";
  :local token "{{AGENT_TOKEN}}";
  :local interval "{{SYNC_INTERVAL}}";

  :local currentSerial "";
  :do { :set currentSerial [/system routerboard get serial-number] } on-error={};
  :if (\$currentSerial = "") do={ :set currentSerial [/system license get software-id] };
  :if (\$expectedSerial != "" && currentSerial != expectedSerial) do={
    :error "JupiterBD Security: Router Serial/ID mismatch! Script aborted.";
  };

  :local src (":if ([:len [/system script job find where script=\"\$scriptName\"]] > 1) do={ :return }\n" . \
    ":local ep \"\$endpoint\"\n" . \
    ":local tk \"\$token\"\n" . \
    ":local expSer \"\$expectedSerial\"\n" . \
    ":local curSer \"\"\n" . \
    ":do { :set curSer [/system routerboard get serial-number] } on-error={}\n" . \
    ":if (\$curSer = \"\") do={ :set curSer [/system license get software-id] }\n" . \
    ":if (\$expSer != \"\" && \$curSer != \$expSer) do={ :log error \"JupiterBD: Serial mismatch\"; :return }\n" . \
    ":local id [:pick [/system identity get name] 0 64]\n" . \
    ":local activeCnt [:len [/ppp active find]]\n" . \
    ":local secretCnt [:len [/ppp secret find]]\n" . \
    ":local d [/system clock get date]; :local t [/system clock get time]\n" . \
    ":local payload (\"{\\\"event_type\\\":\\\"pppoe_sync\\\",\\\"identity\\\":\\\"\" . \$id . \"\\\",\\\"serial\\\":\\\"\" . \$curSer . \"\\\",\\\"timestamp\\\":\\\"\" . \$d . \"T\" . \$t . \"\\\",\\\"active\\\":\" . \$activeCnt . \",\\\"total\\\":\" . \$secretCnt . \"}\")\n" . \
    ":do {\n" . \
    "  :local res [/tool fetch url=\$ep mode=https http-method=post http-header-field=(\"Authorization: Bearer \" . \$tk . \",Content-Type: application/json\") http-data=\$payload check-certificate=yes output=user as-value]\n" . \
    "  :local parsed [:deserialize from=json value=(\$res->\"data\") options=json.no-string-conversion]\n" . \
    "  :if ((\$parsed->\"backup_now\") = true) do={\n" . \
    "    :local bkpFile \"jos-auto-bkp.rsc\"\n" . \
    "    :do { /file remove \$bkpFile } on-error={}\n" . \
    "    /export compact file=\$bkpFile\n" . \
    "    :delay 2s\n" . \
    "    /tool fetch url=(\$ep . \"/backup\") mode=https http-method=post upload=yes src-path=\$bkpFile http-header-field=(\"Authorization: Bearer \" . \$tk . \",X-Router-Serial: \" . \$curSer) check-certificate=yes output=none\n" . \
    "    :do { /file remove \$bkpFile } on-error={}\n" . \
    "  }\n" . \
    "} on-error={ :log warning \"JupiterBD PPPoE sync retry pending\" }\n");

  :if ([:len [/system script find where name=\$scriptName]] > 0) do={
    /system script set [find where name=\(scriptName] source=\)src policy=read,write,test
  } else={
    /system script add name=scriptName source=src policy=read,write,test
  };
  :if ([:len [/system scheduler find where name=\$scriptName]] > 0) do={
    /system scheduler set [find where name=\(scriptName] interval=\)interval on-event="/system script run \$scriptName" disabled=no
  } else={
    /system scheduler add name=scriptName interval=interval on-event="/system script run \$scriptName" start-time=startup
  };
}
```

### স্ক্রিপ্ট ২: {{ISP_SLUG}}-erp-monitor-readonly (Read-only monitoring — policy=read,test)

```routeros
{
  :local scriptName "{{ISP_SLUG}}-erp-monitor-readonly";
  :local expectedSerial "{{EXPECTED_SERIAL}}";
  :local endpoint "{{ERP_BASE_URL}}/api/network-ingest/{{ROUTER_ID}}";
  :local token "{{AGENT_TOKEN}}";
  :local interval "{{MONITOR_INTERVAL}}";

  :local currentSerial "";
  :do { :set currentSerial [/system routerboard get serial-number] } on-error={};
  :if (\$currentSerial = "") do={ :set currentSerial [/system license get software-id] };
  :if (\$expectedSerial != "" && currentSerial != expectedSerial) do={
    :error "JupiterBD Security: Router Serial/ID mismatch! Script aborted.";
  };

  :local src (":if ([:len [/system script job find where script=\"\$scriptName\"]] > 1) do={ :return }\n" . \
    ":local ep \"\$endpoint\"\n" . \
    ":local tk \"\$token\"\n" . \
    ":local expSer \"\$expectedSerial\"\n" . \
    ":local curSer \"\"\n" . \
    ":do { :set curSer [/system routerboard get serial-number] } on-error={}\n" . \
    ":if (\$curSer = \"\") do={ :set curSer [/system license get software-id] }\n" . \
    ":if (\$expSer != \"\" && \$curSer != \$expSer) do={ :return }\n" . \
    ":local d [/system clock get date]; :local t [/system clock get time]\n" . \
    ":local id [:pick [/system identity get name] 0 64]\n" . \
    ":local board \"unknown\"\n" . \
    ":do { :set board [/system routerboard get model] } on-error={}\n" . \
    ":local ver [/system resource get version]\n" . \
    ":local up [/system resource get uptime]\n" . \
    ":local cpu [/system resource get cpu-load]\n" . \
    ":local free [/system resource get free-memory]\n" . \
    ":local tot [/system resource get total-memory]\n" . \
    ":local hb (\"{\\\"event_type\\\":\\\"heartbeat\\\",\\\"serial\\\":\\\"\" . \$curSer . \"\\\",\\\"timestamp\\\":\\\"\" . \$d . \"T\" . \$t . \"\\\",\\\"identity\\\":\\\"\" . \$id . \"\\\",\\\"board_name\\\":\\\"\" . \$board . \"\\\",\\\"version\\\":\\\"\" . \$ver . \"\\\",\\\"uptime\\\":\\\"\" . \$up . \"\\\",\\\"cpu_load\\\":\" . \$cpu . \",\\\"free_memory\\\":\" . \$free . \",\\\"total_memory\\\":\" . \$tot . \"}\")\n" . \
    ":do {\n" . \
    "  /tool fetch url=\$ep mode=https http-method=post http-header-field=(\"Authorization: Bearer \" . \$tk . \",Content-Type: application/json\") http-data=\$hb check-certificate=yes output=none\n" . \
    "} on-error={ :log warning \"JupiterBD monitor heartbeat retry pending\" }\n");

  :if ([:len [/system script find where name=\$scriptName]] > 0) do={
    /system script set [find where name=\(scriptName] source=\)src policy=read,test
  } else={
    /system script add name=scriptName source=src policy=read,test
  };
  :if ([:len [/system scheduler find where name=\$scriptName]] > 0) do={
    /system scheduler set [find where name=\(scriptName] interval=\)interval on-event="/system script run \$scriptName" disabled=no
  } else={
    /system scheduler add name=scriptName interval=interval on-event="/system script run \$scriptName" start-time=startup
  };
}
```

### ৪. অতিরিক্ত অপরিবর্তনীয় সুরক্ষা শর্ত (RouterOS v6, API & Hybrid Mode Protection)

- বিদ্যমান **RouterOS v6 স্ক্রিপ্ট ও এন্ডপয়েন্ট**, **Direct API / API-SSL Mode**, **SNMP**, এবং **Hybrid Mode**-এর কোনো কোড, টেবিল বা অপশন পরিবর্তন বা ডিলিট করা যাবে না—এগুলো সম্পূর্ণ আগের মতোই সচল ও Selectable থাকবে।
- নতুন দুটি ফ্রোজেন স্ক্রিপ্ট (`{{ISP_SLUG}}-erp-pppoe-sync` ও `{{ISP_SLUG}}-erp-monitor-readonly`) শুধুমাত্র **RouterOS v7 Agent / Hybrid Mode**-এর জন্য যুক্ত হবে। সব মোডে Zero-Touch Auto Identity & Serial Lock সমর্থন বাধ্যতামূলক।
- Preserve all existing v6 scripts, endpoints, database schemas, credentials, transport choices and Hybrid fallback behavior. Do not force existing devices to use a new agent, replace a working API/API-SSL or SNMP path, or silently migrate an installation.
- Apply verified identity and serial/software-ID binding through a shared, tenant-scoped ERP enrollment and authorization layer, using the identity evidence actually available from each selected transport. Never invent a serial, accept an unverified identity or weaken existing authorization. If identity evidence is unavailable or conflicts, flag it as unverified and deny new write authorization rather than silently rebinding the router. Existing SNMP remains strictly read-only.
- The two frozen templates are limited to RouterOS v7 Agent/Hybrid enrollment and must not be installed on RouterOS v6 or forced into Direct API/API-SSL/SNMP-only modes. Preserve existing working scripts and credentials until an explicitly approved, tested and reversible adoption is authorized. No change to protected source, tables, options or frozen templates without explicit owner approval; no third canonical v7 ERP script.
- This is a permanent compatibility and implementation requirement, not a statement that every transport already provides verified automatic identity/serial binding. Validate each mode separately, including backward compatibility, mismatch rejection, tenant isolation, fallback and rollback, before production activation.

### ৫. ডাইনামিক White-Label Script Naming (অপরিবর্তনীয়)

- নতুন RouterOS v7 Agent/Hybrid টেমপ্লেট বা জেনারেটরে কোনো নির্দিষ্ট ISP-র script/scheduler prefix হার্ডকোড করা যাবে না। `{{ISP_SLUG}}` কেবল ERP-তে যাচাইকৃত টেন্যান্টের branding settings থেকে resolve হবে।
- Slug priority: explicitly configured tenant custom prefix (if valid), then `brand_short_name`, then `organization_name`. Normalize and lowercase ASCII; use a short, safe ASCII token (for a multi-word organization name, use the first suitable word). A blank or Bengali-only/non-ASCII name with no suitable ASCII token falls back to `isp`. Examples: Jupiter Online Services → `jupiter`; SpeedNet → `speednet`; বাংলা ISP নাম with no suitable ASCII token → `isp`. A valid custom prefix takes precedence.
- Validate the resolved slug against `^[a-z][a-z0-9-]{0,31}$` with no trailing or repeated hyphen. Reject invalid explicitly entered custom prefixes; do not interpolate untrusted branding text, whitespace, quotes, control characters, or RouterOS syntax into executable scripts. The slug is a presentation identifier, never a tenant ID, credential, or authorization boundary.
- The only two canonical new v7 script and matching scheduler names are:
  1. `{{ISP_SLUG}}-erp-pppoe-sync` — read/write/test, PPPoE control and auto-backup.
  2. `{{ISP_SLUG}}-erp-monitor-readonly` — read/test, strictly read-only monitoring.
- Resolve once during enrollment from trusted tenant settings; persist the resolved names with the tenant/router enrollment identity. Keep script name, scheduler name, scheduler on-event target, and concurrent-job guard consistent. Refuse collisions with unrelated scripts or schedulers and never create a third ERP script.
- Backward compatibility: discover and preserve already-installed ERP script/scheduler names, endpoints, tokens and serial binding, including legacy fixed-prefix names. Never rename, remove, reinstall, duplicate or rotate them automatically, including after a branding change. An explicitly approved migration must verify ownership, preserve intervals and identity, avoid simultaneous old/new jobs, and provide a tested rollback path. RouterOS v6, API/API-SSL, SNMP and existing Hybrid mode protections remain unchanged.
- Owner approval for this policy revision covers only the canonical name placeholder in the two frozen documentation templates and their matching policy references. All other template syntax, permissions and behavior remain frozen. The slug resolver and installer integration still require implementation, synthetic validation and RouterOS v7 acceptance before production use.


### ৬. CI/CD একক ডিপ্লয়মেন্ট সুরক্ষা (অপরিবর্তনীয়)

- Cloudflare Workers Native Build (`scripts/cloudflare-workers-build.sh`) is the sole normal ERP release pipeline. Verify the exact commit SHA and existing build list before submitting a build; never run a duplicate exact-head build or parallel deployment writer.
- `.github/workflows/github-ubuntu-deploy.yml` is retained as **Manual Emergency Backup Release**, with only `on: workflow_dispatch`; no automatic push trigger. Emergency deployment is restricted to explicitly dispatched main releases, with the existing tests, approvals, D1 health/recovery and production activation gates. Manual dispatch is not permission to bypass a running Cloudflare operation, deploy unverified code, or change live data. No workflow file deletion.
- Candidate version upload is not production activation. Independently verify D1 health, exact artifact identity, backups and all mandatory release gates before changing traffic; keep production unchanged without owner-approved activation.

### ৭. স্থায়ী Cost-Control ও Zero-Paid Infrastructure Policy (অপরিবর্তনীয়)

Owner-approved permanent addition: target **$0.00 incremental build and infrastructure spend**. All previous data protection, tenant isolation, frozen-script and release safeguards remain in force. These repository rules prevent unauthorized paid usage; they are not a guarantee that third-party prices, free tiers or VPS costs will remain unchanged forever.

#### GitHub Actions: owner-managed self-hosted execution only

- Every execution job in `.github/workflows/` MUST use an approved owner-managed Ubuntu self-hosted runner and the exact required labels. The original Oracle selector remains mandatory except for the narrowly allowlisted QA/PR Build pool in the owner directive below. Reusable workflows, matrix values and dynamic runner choices must obey the same restrictions.
- GitHub-hosted runner labels (including `ubuntu-latest`, `windows-latest`, `macos-latest`, their versioned variants and paid larger runners) and automatic paid-runner fallbacks are prohibited. Run CI, typecheck, tests and necessary local build validation on the self-hosted infrastructure. If no eligible runner is online, leave the job queued/blocked and report its actual status; never switch to a paid runner or claim the checks passed.
- Adapt OS-specific commands when moving a workflow to Ubuntu. Require provisioned runtimes and test dependencies; do not install host packages with unattended sudo, weaken host isolation, or run untrusted fork PR code on a persistent runner. Use temporary per-run credential files, pinned host verification and cleanup for existing authorized SSH workflows. Runner registration, isolation and availability must be verified separately; changing YAML does not install a runner.
- Keep workflow permissions minimal, preserve manual production gates, and avoid duplicate checks or unnecessary artifacts/caches. Artifact and cache storage are separate from runner compute: retain only necessary evidence within verified free allowances and never enable paid storage or budget increases automatically.

#### Cloudflare quota protection: one final upload-only verification per PR

- Complete local/self-hosted verification before the final Cloudflare check. Each PR may have **at most one final upload-only Cloudflare Build** using the existing canonical Workers pipeline and `wrangler versions upload`. Inspect existing queued/running/completed builds first; record and reuse the exact commit SHA, Build ID and Worker Version ID. A build already submitted for that PR consumes this allowance; do not submit a second build through another branch, workflow, automation or retry.
- Do not start builds for intermediate edits, repeated status checks, or documentation/workflow-only changes that require no Worker artifact. Do not silently rebuild after the candidate SHA changes or a build fails; report the unverified candidate or failure. Check available free quota before a build and stop when it is unavailable instead of enabling paid capacity or overages.
- Inspect GitHub and Cloudflare automatic branch/path triggers before pushing, so a push cannot accidentally create duplicate builds or activate production. Cloudflare Workers remains the primary release platform; GitHub CI uses the self-hosted runner. Preserve manual-only emergency release workflows and require the existing owner-approved activation and recovery gates before any production traffic change.
- Avoid high-frequency `console.log`, per-request payload dumps and repetitive telemetry/debug logs. Aggregate, sample, deduplicate and rate-limit diagnostics through existing controls while retaining required security, payment, billing and immutable audit evidence. Never log secrets or personal documents.

#### Zero paid external API dependency

- No paid AI API, paid map API or paid third-party monitoring service may be hardcoded, mandatory, silently enabled, or required for core ERP operation, development or testing. Use existing built-in engines and suitable open-source implementations first; reuse canonical services instead of adding duplicate integrations.
- Free/open-source engines must remain usable without a paid subscription or live API key. Any separately authorized optional external adapter must be configurable per tenant, disabled by default when absent, and keep credentials in the existing encrypted vault. Never fall back automatically from a built-in/free engine to a billable service.
- Do not activate paid plans, trials that automatically convert to paid, metered upgrades or budget increases as part of routine development. Verify relevant provider quotas and pricing when needed; report limits honestly while preserving existing customer data, payment integrations and production availability.

### ৮. Owner Directive — Oracle ARM64 Auto-CI and Zero Cloudflare Build Minutes

Owner-approved on 2026-12-01 for Enterprise Phase-2 work. This directive takes precedence over the earlier permission to perform one final Cloudflare upload-only Build: **no Cloudflare-managed Build is authorized for this work**, including a final verification, retry, preview or intermediate feature-branch build.

- Run GitHub Actions jobs on the approved `jupiterbd-oracle` runner using its verified labels: `runs-on: [self-hosted, Linux, ARM64, oracle-dnsb-log]`, except for the explicitly allowlisted staged QA/PR Build pool below. The runner name is not an additional label. No GitHub-hosted, generic self-hosted or Cloudflare fallback is allowed.
- **Owner-approved staged QA pool (2026-12-23; effective only after verified #1090/#1091 production release and required routing review/CI).** `validate.yml` job `build` and `fast-erp-checks.yml` jobs `client-roster-browser`, `security-and-billing`, `network-and-mobile`, and `dashboard-and-billing-regressions` may use `[self-hosted, Linux, erp-qa, qa-heavy-slot]` only when the owner explicitly enables repository variable `ERP_QA_POOL_ENABLED=true`. Unset/disabled routes those five jobs to the original exact Oracle selector; when explicitly enabled, offline QA capacity must queue, never fall back or skip checks. Preserve the canonical exact-Main `fast-erp-checks.yml` `erp-build-only` job, ERP Preflight, path-selected Smart QA, Oracle-specific qualification/diagnostics, production publishing, D1 backups/migrations and all other job selectors and approval gates unchanged. Do not grant a QA runner `oracle-dnsb-log` or another privileged label, shared publisher authority, production credentials, root access, or access to production data. No second publisher; do not modify the existing runner while release is pending.
- Before enabling the pool or starting new listeners: verify the exact release is completed, owner-controlled trusted repo/workflow scope and fork denial, least-privilege permissions, separated per-runner OS/service identity, home, work, diagnostics, tool/cache directories and job scratch, no production secrets/backup directories or Docker/sudo access, sufficient measured CPU/RAM/disk/IO headroom and resource limits. Verify provisioned runtime/browser dependencies before starting any listener. After the reviewed routing is merged with `ERP_QA_POOL_ENABLED` disabled and the host/repository safety conditions are demonstrated, the owner may qualify at most two QA-only listeners for the manual `qa-runner-pool-smoke.yml` job `synthetic` (exact Main only, explicit confirmation, no checkout, production secrets, or live-service access). The smoke must run with the pool variable disabled. Assign the dedicated `qa-heavy-slot` capacity label to at most two qualified local listeners across all workflows and runs, never to Oracle. Do not rotate a labeled runner while any job is active; rotation is only between fully drained qualified pairs. This is the sole additional direct QA selector allowed while the pool variable is disabled. Require two successful smoke jobs on distinct runners with overlapping execution, loopback ephemeral ports and unique private temp files before enabling normal QA/PR Build routing. Retain the two-lane capacity cap until a separately reviewed capacity qualification and policy update authorize expansion. The shared QA account and registration alone are not isolation or capacity evidence. Do not enable the variable before these smoke conditions pass. All assertions, exact build identity, backup/restore, D1 migration, release and locked UI/data protections remain mandatory; no CI result may be inferred from this policy change.
- Keep automatic main/PR typecheck and regression tests in the existing self-hosted CI workflows. Reuse canonical tests and cover the existing web and Enterprise Phase-2 modules; do not duplicate implementations or create a parallel release pipeline. Local Wrangler type generation is permitted as part of typecheck because it does not invoke Cloudflare Builds or publish a Worker.
- Keep Cloudflare automatic production and preview build triggers disabled/excluded before any feature or CI push. Never invoke a Workers Builds trigger/retry endpoint, `wrangler preview`, `wrangler deploy`, `wrangler versions upload`, remote D1 migration, or production command from an automatic CI/test lane. Cloudflare Workers remains the hosting platform; any later separately authorized artifact upload must use the self-hosted runner and existing release/recovery gates without spending Cloudflare Build Minutes.
- **Production Worker #1316 is frozen for this task.** Preserve its version, traffic allocation, bindings, secrets, routes, data and existing devices. Preserve manual emergency workflows and their authorization gates, but do not dispatch them as CI. Mobile/Expo/APK builds remain deferred under the existing web-completion rule.
- Require approved runner isolation, provisioned architecture-compatible dependencies (ARM64 remains mandatory for Oracle-pinned jobs) and least-privilege credentials. Do not install host packages with unattended sudo or use production collector data for synthetic tests. If GitHub fails before creating jobs or the runner is unavailable, preserve diagnostics and report CI as blocked; a label change, local syntax check or successful unrelated build is not proof that automatic CI executed.

#### Owner clarification — local verification while Actions billing is locked

On 2026-12-01 the owner identified the zero-job Actions failures as an organization billing lock and explicitly authorized **Oracle or local typecheck and unit tests** to finish Phase-2. Stop repeating Actions startup investigations for this known blocker. Use isolated fixtures without production data or external device/payment/SMS writes, record the actual test environment and results, and keep automatic workflow jobs pinned to the approved Oracle labels except for the later explicitly allowlisted, owner-enabled QA pool above. A local pass must be reported as local verification, not as a successful GitHub Actions run. This permission does not authorize any Cloudflare Build, deployment, paid runner, paid API, live migration or change to Production Worker #1316.

## Language & Communication Rule
- Always reply to the user in clear Bangla or Banglish (Bengali written in English script) with concise, step-by-step explanations.

## Language & Communication Rule
- Always reply to the user in clear Bangla or Banglish with concise, step-by-step explanations.

<!-- BEGIN owner-approved PPPoE installer lifetime freeze -->
## Owner Directive — PPPoE Agent, 1-Line Installer and Connection UI Lifetime Freeze

Owner-approved on 2026-12-02, including the subsequent explicit UI scope. Complete the currently authorized large-router batch-sync, RouterOS `:return` correction and shared connection-control UI alignment, their review, and acceptance before recording the final baseline. This authorization does not extend to the following six-mode/failover development or other future changes.

- After acceptance, preserve the canonical PPPoE Agent, one-line download/import installer, dedicated installer interface, and the selected server protocol boundaries listed in `docs/mikrotik-pppoe-installer-freeze.json`. Their source, request/response field types, authentication, installation ownership checks, scheduler behavior, command/ACK and exact-session semantics are frozen for the lifetime of this owner directive.
- The same freeze covers the selected shared premium ON/OFF control in Customers, Billing List and Monitoring List: ON has its knob on the right, OFF on the left, pending activity stays inside the knob, and the independent Online/Offline dot badge retains its observed-state meaning. Preserve the accepted saved Zone/Sub Zone/Box selection, late-option loading and intentional-clear behavior, together with the automated regressions for these contracts. Use the manifest's dedicated component/style files and narrow route, form and test boundaries; do not freeze unrelated customer fields, complete routes or shared layouts.
- New API/API-SSL, VPN, SNMP, Hybrid, routing and failover work must use separate transport/orchestration code and the accepted protocol. It must not rewrite the frozen RouterOS programs, add another canonical script/scheduler, weaken a protected validation, or silently replace the one-line installer. This is not a freeze of all `workers/app.ts`, the whole MikroTik workspace, the customer UI, or every shared transport module.
- The manifest records the reviewed base commit and SHA256 hashes of the final accepted files or selected source boundaries in the same release candidate. The base commit identifies the review starting point; it is not a claim that later accepted source already exists in that commit. Normalize only CRLF to LF when hashing. Do not normalize syntax, whitespace within lines, JSON types, or RouterOS escapes. Existing owner-frozen PR #912 documentation source remains independently protected and must not be repaired or regenerated.
- Run `node scripts/test-mikrotik-pppoe-freeze.mjs` in the existing regression lane. Its default check must reject missing/changed protected source, missing boundaries, invalid hashes and an unfinished baseline. During this authorized work only, `--validate-pending` may inspect the pending structure; it is not an active freeze, acceptance result or release pass. Hash inspection never authorizes a change or writes a new baseline automatically.
- A future edit, deletion, relocation, bypass, regenerated hash or reduced manifest coverage requires explicit owner **unfreeze approval for the particular new scope**, even for a bug, failed test or desired refactor. Record that approval and its reason, affected boundaries, previous baseline and validation/acceptance evidence in the manifest's `owner_unfreeze_records`; make the smallest approved change, then establish and review a new accepted baseline. Do not treat this present task's authorization as future unfreeze approval.
- Protect the guard, manifest and this directive through the same owner review. Never remove/skip the guard, replace the manifest with current hashes merely to clear a failure, or weaken existing regression/production gates. Read-only inspection and additional tests remain permitted. A source freeze does not establish actual RouterOS success; retain separate device receipts, complete inventory and live release acceptance evidence.
- These are repository policy and automated source-drift checks under owner control. They do not make Git history or owner-approved edits technically impossible, and do not claim that GitHub administrator rules, branch protection or an external signature service have been configured.
<!-- END owner-approved PPPoE installer lifetime freeze -->

## Owner Directive — Two-Step Lifetime Freeze Approval

Owner-approved on 2026-12-03 (Asia/Dhaka). This directive governs the timing of new lifetime locks and permission for subsequent changes. It takes precedence over earlier wording that could treat QA, deployment or general acceptance as sufficient owner confirmation. Existing owner-confirmed locks and their safeguards remain in force.

### 1. User Confirmation Before Locking

- Deploy the approved feature, UI or router script through the existing QA and production gates first. The Project Owner must then inspect the live result and explicitly confirm **"এটি ঠিক আছে, লক করে দাও"** (or an equally explicit written confirmation of that live result).
- Only after that confirmation may the reviewed scope be newly included in the lifetime Freeze Manifest or promoted to its final accepted/frozen baseline. Record the owner's confirmation, the confirmed live release SHA, the affected files or boundaries, and the acceptance evidence. Never substitute a test pass, a deployment receipt, silence, a generic approval, or an earlier pre-deployment request to freeze for this post-live confirmation.
- While the current Agent 1.24 release awaits that confirmation, existing candidate source-integrity checks and regression guards remain mandatory; they are not evidence of owner-confirmed lifetime acceptance. Do not claim the current release is permanently locked merely because candidate hashes already exist. This clarification must not remove protection from any previously owner-confirmed lock or weaken a QA/release gate.

### 2. Zero Touch and Hard Warning Before Unlocking

- After owner-confirmed locking, do not edit, delete, rename, relocate, regenerate, reformat, replace or otherwise change any protected feature, UI, router script, protocol boundary, protected test or hash. New work must preserve that locked scope exactly. A bug, failed test, refactor, dependency update or urgent task is not an automatic exception.
- If a protected change is essential, stop **before touching the locked source** and send the Project Owner a clear **Hard Warning Message** identifying **(a)** the exact locked component/files/boundaries proposed for change and **(b)** the concrete expected system effects and material risks, including relevant behavior, compatibility, data, credentials, permissions, scheduler or service-continuity implications. State what cannot yet be verified and the intended validation/rollback approach without inventing risks or claiming success in advance.
- Wait for the owner's explicit written permission for that stated scope after the warning. Earlier feature, merge or deployment authorization does not replace this scoped unfreeze permission. Without it, no unlock, protected edit, hash refresh, coverage reduction or policy/guard bypass is permitted. Read-only diagnosis and work outside the protected scope may continue.
- Record an approved exception in `owner_unfreeze_records` with its scope, warning/approval, reason, previous baseline and verification evidence. Make only the approved change and retain all unaffected protections. After deployment, obtain the owner's new post-live confirmation under step 1 before establishing the replacement lifetime baseline.

This directive itself may not be weakened or removed without explicit written owner authorization.


## Owner Directive — Reference Design Compliance (2026-12-05, Asia/Dhaka)

Owner-approved reference-design scope: preserve all previous rules, exact-commit qualification, root-owned owner-design approval, tenant isolation, strict ON = Show / OFF = Completely Hide, and every existing frozen boundary. This addition does not authorize changing the lifetime manifest or bypassing any QA or release gate.

- Match the owner's supplied desktop and mobile reference images in layout, colours, typography, spacing, alignment, icons, buttons, card geometry and shadows. Do not introduce unrelated designs. Preserve working accepted views, including the currently accepted mobile Billing card layout, except for the specifically requested compact Action menu and photo preview.
- Shipped default palette: primary #0088CC, secondary #7A2382, blue tint #E6F4FA, purple tint #F3EAF4, canvas #F4F7FA, surface #FFFFFF, text #1E293B. Resolve styling through existing centrally configurable appearance tokens and tenant overrides, not hardcoded tenant data or forced palettes. Support Light and Dark modes.
- Keep compact PC tables and mobile cards, consistent sidebar submenu alignment, a compact scrollable Action menu, and click-to-enlarge authorized customer photos. Preserve the frozen ON/OFF control, independent connection observation and timer. Do not introduce duplicated customer controls or show disabled/unauthorized fields.
- Visual QA must compare actual rendered browser screenshots against the supplied references at desktop widths 1280, 1440 and 1536 CSS px and phone widths 360, 390 and 412 CSS px in both themes, including saved layouts, permissions and navigation. Check overflow, overlapping text, photo preview, menu reachability and interactions. Automated PASS alone is not evidence of reference fidelity.
- Preserve existing Billing, Payment Gateway, RouterOS Agent, Collector and database behaviour. The separately authorized Left-client list filtering is a presentation/read-scope change, not a deletion or financial adjustment. Release only after existing qualification and owner-design approval. Obtain explicit post-live owner confirmation before recording any new lifetime design lock.

- The accepted live Billing phone-card dimensions are the sizing reference for the ordinary Client, Monitoring and Left Client lists. Do not change Billing card sizing to match another page. Reuse its spacing, portrait geometry and surface tokens for the other lists, allow content-dependent height for legibility, preserve expanded/custom details, and retain each page's original actions and permissions. No new control or synthetic network state in Left Client history; no change to frozen connection-control geometry. Verify actual rendered sizing against Billing before publication.

## Owner Directive — Permanent Cross-List Billing Design Parity (2026-12-06, Asia/Dhaka)

The owner explicitly requires **Billing List to be the single canonical visual and interaction reference for all corresponding ERP customer lists, at all times**, not merely a one-time copy or a few matching Settings buttons. This rule applies to **Client List, Billing List, Client Monitoring List and Left Client List**, and to any future customer/subscriber list that uses the same list-workspace pattern.

1. **Always one shared list design contract.** The same visual shell, header and toolbar order, search and filter presentation, KPI/card sizing and spacing, table header and row density, text sizes, colors/theme tokens, column visibility/order/width settings, saved view controls, page-size control, action-menu trigger and behavior, pagination, desktop grid, responsive breakpoints and mobile card presentation must be consistent across these lists wherever the control is applicable and authorized. Keep the accepted Billing desktop and mobile design and sizing as the reference; do **not** change Billing merely to match the others.
2. **Changes must propagate automatically via shared implementation.** When a future task modifies any shared Billing List design, size, view, columns/settings UI, toolbar, menu, card, table or responsive interaction, implement that change in the common reusable component/CSS/configuration used by all applicable lists, **in the same change/PR/release**. A one-page Billing-only override, duplicated CSS, or one-off visual patch that leaves Client/Monitoring/Left inconsistent is not considered complete. Audit and migrate existing one-page selectors and inline styles toward the common components without rewriting their underlying business logic.
3. **One layout contract, independent authorized data.** Consistent design does not mean identical database columns, statuses, filtering semantics, permissions, billing operations, monitoring observations or Left-history workflows. Each list shows only its valid and RBAC-authorized fields/actions. Left Clients appear exclusively in the Left list, never by reclassifying or deleting customer records; do not fabricate billing or connection data. Preserve the distinction between Billing Status and observed MikroTik presence and do not restore the removed separate Client Status field. Preserve the owner-protected ON/OFF button boundaries and the approved Billing phone-card dimensions.
4. **User-configurable presentation remains supported.** Saved column order, width, visibility, merged information, appearance, row-action preferences and default settings must use the same interaction design. Keep each list's personal preferences isolated and tenant/staff scoped; preserve published layout and permission rules. If a particular setting is not supported by a list, hide or disable it accurately rather than presenting a dead control or copying a financial action to Monitoring/Left.
5. **Mandatory cross-list verification with every shared design change.** Before merge/release, exercise all applicable lists together at 360, 390, 412, 980, 1024, 1280, 1440 and 1536 CSS px, in Light/Dark modes. Verify actual browser geometry, no page overflow, header/cell alignment, menu open/close, column persistence and isolation, filter usability, photo zoom when authorized, compact row/card height, responsive sidebar interaction and proper RBAC-hidden controls. Compare each list against the accepted Billing reference; a PASS on Billing alone or on a source-based mock is insufficient. Do not weaken tests to hide visual differences. If parity fails on any list, the shared release remains unfinished.
6. **No automatic production mutation or new lifetime freeze.** This is a standing design and engineering consistency requirement for future authorized work, **not** blanket permission to change protected source or deploy. Existing AI_RULES.md owner approval, two-step lifetime freeze, scope review, QA and production verification gates continue to apply. Any exception to cross-list parity must be explicitly requested and documented by the owner.

7. **Mandatory shared design root and propagation guard (owner directive, 2026-12-07).** All four corresponding list routes must consume the same `BillingReferenceListFrame` presentation primitives and `billingReferenceWorkspaceAttrs` root, with `data-billing-reference-master="billing"`. Keep canonical shared presentation tokens in the common stylesheet, not separate per-route copies. Implement common visual changes at this shared source and migrate remaining route-specific design overrides only with reference-preserving browser QA. Preserve distinct URL/loaders/actions, billing and monitoring data semantics, and per-list tenant/staff saved preferences. Embedded device-specific monitoring is not a full subscriber list. Add a real browser propagation check to the existing four-route matrix: changing a shared design token must change the corresponding rendered control in every applicable route. Do not clone the Billing financial actions or force a new design on Billing. Treat a shared-root or propagation failure as a release failure; no protected code, schema, production deployment or new freeze is authorized by this rule.

8. **All status views inherit the Billing master (owner clarification, 2026-12-07).** Include Pending, Active, Free, Personal, Inactive, Left, All, and every other enabled or future Billing Status/filtered customer-list view; these are not exceptions to the shared contract. Reuse the existing scoped Client/Billing routes and `billing_status` filter, keep lifecycle status and payment status separate, and keep Left exclusively in the existing Left Client history list. Do not create duplicate status-specific CSS, loaders, or copied pages. All status views must retain canonical shared controls and inherit shared design changes automatically. Exercise all five ordinary statuses in both real list loaders with tenant/Branch/POP scope and Left exclusion; include their rendered views in phone/desktop Light/Dark propagation checks in addition to the core four-list matrix. This rule is about presentation and verification, not changing status classification, financial behavior, permissions, or records.

## Owner Directive — Temporary Build-Only Release Mode (2026-12-20, Asia/Dhaka)

The owner confirms the current ERP customer population is for testing and authorizes temporary Build-Only Release Mode until an explicit instruction to restore Full QA. This supersedes prior requirements to run the lengthy automatic Client Roster Browser, Dashboard & Billing Regression, Security & Billing and Network & Mobile suites during this test phase only. Keep all test source and full workflow definitions; manual Full QA remains available in Fast ERP checks. The existing PR Validate ERP Build job must succeed on the exact candidate, and the Main push ERP Build must succeed on the exact release SHA. The pinned Oracle qualification must perform a real build, retain compact source-freeze/schema checks and report skipped regressions honestly. Never mark skipped suites as passed. All existing root-owner approval, release pin, schema/migration/backup, payment/tenant/security runtime, secret, single publisher, no paid cloud build, and live verification protections remain mandatory. Production payment credentials and customer onboarding remain separate from this temporary QA directive. To restore Full QA, restore the four automatic workflow job conditions, set scripts/oracle-deploy/release-mode to FULL_QA, and install the reviewed canonical release through the existing owner-controlled process. No permanent removal of test coverage is authorized.

## Owner Directive — Test-phase simplified release and one-use identity recovery (2026-12-20 Asia/Dhaka)

Owner authorizes temporary relaxation of automatic frozen-file hash qualification during test-only ERP phase. Retain Full QA and historical freeze records. Preserve exact candidate/Main Build success, explicit owner approval, root-owned authorization, backup/additive migrations, tenant/payment runtime safeguards, encrypted secrets, single publisher and actual post-deployment identity. For this one recovery only, owner approves exact deployed Cloudflare deployment 7fb68bd1-5929-4c0f-a494-173d1a2764e4 / version adb19b2c-a234-42d0-aed6-6b83757cbb5d (100% traffic) lacking SHA. Recorded Oracle ancestor 6d10927cd9debb23ad8d3b3e5d237117c017a420 is used only for conservative migration ancestry, not as an inferred current Worker SHA. Recovery is root-armed for exact new Main commit, expires, reverifies Cloudflare identity before migrations and publishing, retains non-retryable publish intent, and requires actual new SHA header before consuming authorization. Changed deployment, nonempty mismatched header, expiry or unexpected commit fails closed. No general missing-header exception; restore Full QA upon owner instruction.


## Owner Directive — Permanent No-Code module controls and fast execution (2026-12-21, Asia/Dhaka)

All ERP modules must expose their own settings in their standalone module menus. Payment providers (bKash Tokenized V2, Nagad, PayBill, Webhooks, SSLCommerz and others) must allow authorized owners to manage Sandbox/Production selection, encrypted credential save/edit/re-authenticated reveal where permitted, connection testing, enable/disable, and relevant scope controls through the UI. Do not use permanent hard-coded activation locks or require source edits or an agent approval for routine owner configuration. Incomplete credentials, missing verified provider endpoint, pending transactions, rejected connection, missing merchant mapping, tenant/RBAC restrictions, or unavailable adapters must be reported truthfully as a specific actionable readiness issue; choosing a mode or saving credentials must not claim verification or silently activate real payments. Provider-server proof, TLS/approved endpoint validation, idempotency, rate limits, financial ledger and billing guards, encryption, audited access, and Preview/Sandbox isolation are mandatory.

Work quickly and simply; reuse existing modules, avoid redundant checks and repeated trivial approvals, and continue the approved test-phase Build-Only Release Mode until the owner restores Full QA. Keep the historic freeze records and tests; apply the owner's explicit exact-candidate exceptions to the affected files only. Enforce mandatory TypeScript + ERP Build, appropriate targeted payment tests, safe migration/backup guards where schema changes exist, a single publisher, and actual live health/release verification. Do not disable safety-critical guards or falsely report successful checks. This permanent directive governs future UI and execution design; it does not authorize unverified transactions or retroactive modification of unrelated legacy data.

## Owner clarification — shared Monitoring list profile (2026-12-21, Asia/Dhaka)

The owner explicitly selects the existing Client Monitoring List as the shared visual reference for Client List, Client Monitoring List and Billing List, superseding the previous requirement for isolated personal column preferences for these three operational lists. Share one staff/tenant-scoped column order, visibility, widths and merged-information profile; reuse the existing shared design primitives, preserve RBAC and independently authorized data/actions. Use the current Monitoring preference once, then retire the obsolete local UI preference keys so old layouts cannot be restored on another page. Do not retain separate UI-profile backups or fall back to archived UI copies. This clarification does **not** authorize removal of D1 records, database/recovery backups, configuration/secrets, frozen source, financial safeguards, or Left history. Client/Monitoring include all eligible customers; Billing shows only eligible customers with an actual bill in the selected invoice period. The required cross-list browser test and exact build remain mandatory; this is not authorization to merge or publish an unverified PR.

## Owner directive — module boundaries and release testing (2026-12-22, Asia/Dhaka)

- Use `src/config/sidebarMenuConfig` as the single presentation map for staff navigation. Apply saved visibility, ancestor OFF/Hide, license, tenant and RBAC checks first. Remove unavailable items from the DOM entirely, including search and phone views. Keep the fixed sidebar and top search bar on the same monochrome theme surface in Light and Dark. Never change persisted menu identifiers or route targets for a layout adjustment.
- Keep settings in their functional module. System & Master Control owns only global permissions, module visibility, license/expiry and white-label controls, with read-only system health for diagnosis.
- Auth, Client_POP, Billing, MikroTik_API, OLT_SNMP, SMS_Gateway and Attendance own their internals. Only `src/core/eventBus` may carry new inter-module messages. No direct cross-module imports, cross-writes or edits to another module's files. Bind listeners at the composition root and isolate their failures. Keep reviewed existing integrations working until migrated with regression evidence. Never expand an exception silently.
- Preserve every active flow, record, route, ON/OFF value, security check and owner-protected boundary. No legacy revival. No embedded IPs, ports, domains, ISP names or credentials. Derive tenant_id from verified context, apply RBAC server-side and never mix tenant state. Keep uncertain files and document them. Deletion requires proof of zero references, including dynamic access and workflows.
- Run fast preflight before path-selected tests. UI changes get lint and UI checks, isolated modules get their own tests, and core, dependency, schema/migration changes and main releases get heavy QA. Keep manual Full QA and every mandatory build, fixture, TypeScript, independent QA, freeze, assertion and publication guard. Report skipped or unavailable evidence separately. Never infer permission to publish from passing checks.

### Owner update — preflight checks (2026-12-22, Asia/Dhaka)

- Retire the synthetic GnuPG export and double-restore case and its GnuPG prerequisite from QA. Retain the migration ledger, isolated restore and data preservation tests. Leave production backup, encryption, recovery validation, migration safeguards and rollback unchanged.
- During BUILD_ONLY, a confirmed Cloudflare API connectivity outage during type generation is a warning. Fresh local Worker types, React Router types and tsc still have to pass. Other failures block. FULL_QA or ERP_STRICT_QA=1 restores strict connectivity handling. Never use this exception to authorize a production change or bypass a provider, permission or data integrity check.

## Permanent three-tier cascading RBAC and zero-hardcoding constitution · 24 December 2026 · all ERP modules

These owner instructions supersede earlier requirements for artificial administrative locks in the ERP. They apply to new work and changes to existing modules.

1. **Zero backend hardcoding.** Never fix business rules, time windows, quotas, IPs, ports, domains, enablement values or UI locks in application code. Store policy in validated, tenant-scoped configuration and expose it in the appropriate owner UI. Use the existing secret store for credentials. Preserve current choices during upgrades. No forced 24-hour UAT, fixed invoice lists, HOLD screens, repeated passwords or approval checklists for routine configuration, tests or switches. Provide direct configure, test, ON and OFF actions. Report real prerequisites with a link to correct them.
2. **Master Admin owns the platform.** License modules per ISP from the SaaS control panel. ON/Show makes a module available within that tenant's permissions. OFF/Hide removes it from navigation, links, forms, selectors, actions and permission editors. Enforce the same decision on the server for direct URLs, data requests, APIs and exports. Never render a disabled substitute. Managed tenants cannot substitute an installation ID or grant themselves missing platform rights.
   Master Admin controls every tenant's features, security policy and granular import and export permissions, including their branches and POPs. Hide anything disabled at this level throughout the ERP and return HTTP 403 on direct API requests. Never accept a tenant identifier supplied by a lower tier as authority.
3. **ISP SuperAdmin** manages roles, module visibility, View, Create, Edit, Delete, Print, individual imports, individual exports, phone and secret masking, bulk actions, and branch and POP ceilings within the Master grants. Never infer Export or Print from View. An ISP grant can narrow a platform grant and can never widen it.
4. **Branch and POP/reseller admins** are scoped sub-tenant operators. Only an explicit ISP delegation allows management of their own staff and bill collectors. Verify all target assignments, the actor's own effective rights and all parent ceilings on every request. Reject self-elevation, peer-admin edits, subdelegation and out-of-scope data. Recheck revocation without waiting for the next login.
5. Separate client, billing, collections, BTRC log and SMS log exports and receipt PDF/printing. Separate client, bulk bill, payment, MikroTik PPPoE, inventory and ONU imports. Audit each operation with tenant, actor, role, tier, timestamp and file type on the server before data leaves or changes. Never log payloads, credentials or customer data. Distinguish authorization from successful completion.
6. Enforce tenant_id isolation and payment idempotency silently and atomically. Authorization, verified payment results, integrity, confidentiality, consent and concurrency checks belong on the server. No client-side switch can bypass them. Test both allowed and denied UI and direct requests, including cross-tenant and cross-POP cases, revocation and retries. Test with synthetic data. Production release, backup and migration gates remain separate from product controls.

### Universal permission engine · all menus, submenus, dashboard cards, widgets and actions

Apply the three tiers above to every new or existing resource, including direct URLs, loaders, forms, API aliases and downloads. Register stable resource identities and actions in the shared catalog. Persist grants and presets through the appropriate admin UI. Resolve authorization from tenant identity, current grants, assignments and scope. Do not hardcode privileged role names in feature checks. Re-evaluate inherited restrictions server-side and omit inaccessible data before serialization.

- Show / Hide controls visibility. None (Hide) removes the item and blocks access. Read permits lists, cards and detail views only. Write adds creation and editing only. Neither Read nor Write grants delete, export, sensitive printing, settings, bulk operations or privileged commands. Full Access grants only actions allowed by every parent and the authenticated scope. Provide one-click presets and expandable action checkboxes. Hiding a parent also hides its descendants. A personal layout must never restore denied items.
- Clients require distinct View, Create, Edit Profile/Package, Enable, Disable, Disconnect, Delete, unmask phone, reveal PPPoE secrets, Import and Export rights.
- Billing and Collections distinguish Receive Bill, Create Invoice, Discount, Edit Bill, Extend Expiry/Grace, Approve and Reject Settlement, Refund, Void, Print/PDF Receipt, Import Bills, Import Payments and Export Reports.
- Payment gateways distinguish viewing settings, configuring credentials, switching master or environment, revealing secrets, querying and reconciling. Branch, POP and reseller controls distinguish create, edit, add/recharge credit, deduct/adjust credit, tariffs, ledger view and ledger export.
- SMS distinguishes manual send, bulk send, gateway configuration, template management, automatic triggers, log viewing and log export. Network, MikroTik, OLT and both collector modes distinguish live status/graphs, PPPoE control, ONU control, router configuration, collector configuration, alerts, BTRC NAT log search and export.
- Separate storage and backup management, inventory management and sale, attendance administration, and sub-role and permission management. Audit bill receipt, client enable/disable, credit adjustments, imports, exports and all other sensitive operations with authenticated user, role, tier, timestamp, tenant and scope. Include the file type for transfers.
- Omit unauthorized UI controls without notices on normal screens. Only an attempted denial gets HTTP 403. Use the matching bilingual message below or identify the exact missing action in English and Bangla, including Export Permission Required, Import Permission Required and Bill Receive / Credit Permission Required.

  - 403 Access Denied: এই মডিউল বা পেজটি দেখার অনুমতি আপনার নেই।
  - Read-Only Access: আপনার শুধুমাত্র তথ্য দেখার (Read) অনুমতি আছে। পরিবর্তন বা এক্সপোর্ট করার অনুমতি নেই।
  - Write Permission Limited: আপনি তথ্য যোগ বা এডিট করতে পারবেন, কিন্তু ডিলিট, এক্সপোর্ট বা সেটিংস পরিবর্তনের অনুমতি নেই।

## Data-dependency protection for Studio and all settings

- No delete while data exists. Before removing, archiving, replacing, resetting, restoring or importing over a menu, submenu, form field, table column or dashboard card, resolve its stable ID and underlying record dependencies in the authenticated installation. Include disabled items, children and indirect references. Preserve separate tenant, branch and POP ownership. Hiding an item is reversible and must retain its data.
- Count actual non-empty records on the server. Numeric zero, false and file references count. Never trust a client-supplied count. Recheck in the write transaction and reject any positive count with HTTP 409 and a bilingual message. Never interpret a read failure or an unknown binding as zero.
- Use “Cannot Delete: এই ফিল্ড বা মেনুতে বর্তমানে [N]টি তথ্য জমা আছে। এটি ডিলিট করতে হলে আগে তথ্যগুলো অন্য ফিল্ডে ট্রান্সফার করুন অথবা খালি করুন।” Replace [N] with the current count. Offer a permitted transfer only when the record owner, target, type and options are compatible. Never overwrite an occupied target, infer a cross-module record mapping or leak values in previews or logs.
- Moves and explicitly confirmed clearing of custom values require separate authorization, current schema and data versions, an atomic D1 transaction, actor audit and a fresh count before deletion. Never purge customer, billing, payment, audit or log records through the builder. Only a confirmed zero dependency count permits removal.
- Restore Default Settings requires a named section, current edit entitlement and one explicit confirmation. Reset only that section. Preserve stored records, credentials, scoped access ceilings and other settings. Never grant permissions, enable delivery or activate payments as a reset side effect. Test simultaneous edits, ownership, rollback and isolation.

## Permanent JupiterBD brand and layout rule

For every new feature, fix, redesign or update, use the owner-approved Dashboard, Sidebar and menu states as the visual reference (baseline #1123 and #1124). Apply this automatically without requiring another color or style request. Only an explicit owner decision changes the default design.

Reuse the shared shell, components and Appearance Studio tokens for the Jupiter Online Service logo palette, typography, icon sizes, spacing, borders, corners, shadows and card density. Match active, hover, focus and selected states across headers, menus, submenus, forms, tables, dialogs and buttons. Preserve the compact navigation and responsive layout. Do not copy raw color values into individual pages or introduce a competing palette. Honor saved tenant branding, semantic status colors, readable contrast, RBAC and OFF visibility.

For UI changes, compare the affected screens with the approved shell on desktop and mobile in Normal and Dark modes. Include brand and responsive regression evidence in the PR and correct unintended differences before release.

## Human-style code quality and maintainability

- Write clean, modular, production-ready code using the existing architecture. Use concise, meaningful and domain-specific variable and function names; avoid unnecessary abstractions, robotic boilerplate, dead code and unused code. Keep formatting consistent with the surrounding code.
- Avoid obvious line-by-line comments. Retain brief, high-value explanations where needed for security, RBAC and tenant isolation, billing and financial calculations, or complex MikroTik/OLT/network behavior. Preserve existing meaningful security and operational documentation.
- Write simple, polite, natural Bangla and English UI copy for Bangladeshi ISP staff and subscribers. Preserve existing functionality, layout, white-label design tokens and strict ON = show / OFF = completely hide behavior.
- Production browser and Worker bundles must be minified, without published source maps or routine console.log/console.debug calls. Keep console.error/console.warn and existing structured audit and security logs; do not remove side effects in log arguments. Never treat minification as an authorization or secret-protection boundary.

These owner-approved additions supplement all earlier rules; no schema, API, security, migration or release gate is weakened.

#### Owner-approved future CI efficiency — josimbd/isp-erp1 (29 December 2026)

- Exact Main build, initial/isolated preflight and selected checks remain required for code/schema changes. Only the four heavy PR QA lanes may be reused on a normal two-parent Main merge after independently verifying the identical Git tree, both merge parents, same-repository merged PR, successful exact PR Build and full canonical run/jobs, and recent run-bound evidence. Reuse is opt-in via `ERP_TREE_QA_REUSE_ENABLED=true` after reviewed activation and a verified real proof. Missing, stale, ambiguous, changed, or unverified evidence means FULL QA. CI/test/policy/config, D1 migration, dependency/lock, direct push, merge queue and manual qualification changes do not qualify for heavy reuse. No failed/skipped test is represented as passed.
- Only explicitly allowlisted documentation text paths may omit heavy QA. Any executable, SQL, settings, migration, lockfile, test or unrecognized path retains full safety gates; documentation in the same change does not relax them.
- Cache npm package content only, scoped by OS/architecture/Node/lockfile; never reuse node_modules, secrets, production credentials, or suppress locked npm ci. Check current repository cache occupancy before restoring/saving, skip cache on unknown or high usage, and never raise the included 10 GB limit or enable paid overage. Keep visual evidence quota-aware.
- All ERP GitHub production publishers share the non-cancelling `isp-erp-production` concurrency group. Only the superseded revision of the same PR is auto-cancelled. Retain one production publisher; the GitHub lock does not serialize independent native Cloudflare or Oracle processes. Before releasing through any external publisher, explicitly verify no other publisher is active and retain the existing exact release/D1/recovery gates.
- Before each production activation, record an annotated, date-stamped tag of the previously verified live source SHA bound to the current candidate, and verify the tag remotely. The release checkpoint is source protection only; the independently verified D1 Time Travel/recovery and binding/secret preservation gates remain mandatory. Never force or delete an old stable tag. Manual emergency publishers require the checkpoint; the historical one-release bKash workflow is not revived. For native Cloudflare publishing apply the same checkpoint and single-publisher precondition manually before any upload or activation.
