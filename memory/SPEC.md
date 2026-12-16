# PrintDrop — SPEC (Stage 1)

Multi-tenant SaaS for print shops / cybercafés. French UI (i18n dictionary in frontend/src/i18n). EUR, amounts stored in cents.
Full architecture: /app/docs/ARCHITECTURE.md.

## Apps / routes
- Public landing `/`, login `/login`, register `/inscription` (creates org + first shop + owner).
- Customer portal (no account) `/s/:slug` — upload PDF/PNG/JPG, options (format A4/A3/A5/Letter/Legal, N&B/couleur, recto-verso, copies, page range), counter services (photocopies N&B/couleur, scan), live server quote, order → `/suivi/:code` (tracking requires code + phone).
- Dashboard `/dashboard` (orders + KPIs + detail sheet w/ status/payment/signed doc link), `/dashboard/tarifs`, `/dashboard/boutique` (settings + printable QR poster + new shop), `/dashboard/equipe`, `/dashboard/journal`.
- Super-admin `/superadmin` — stats, orgs list, suspend/reactivate, plan, platform audit.

## Roles
- platform_role superadmin (user field): /api/admin/* only, NO tenant data access (GET /api/shops → 403).
- tenant roles (membership): owner (all), manager (orders, pricing, shop edit, staff read, audit), operator (orders read/update/pay, docs, shop read).
- Cross-tenant ids → 404. Missing permission → 403. Suspended org → tenant routes 403, public portal 404.

## Business rules
- Prices computed server-side only; duplex discount % applied when duplex and >1 page.
- Status: pending→printing/ready/cancelled; printing→ready/pending/cancelled; ready→picked_up/printing/cancelled. picked_up requires paid.
- Payment Stage 1: counter only (cash / card_terminal) recorded by staff; online payment NOT implemented (no simulation).
- Upload token required to attach a doc; a doc attaches to one order only. Orphan uploads deleted after 24h (background task).
- Document files served only through /api/files/{id}?exp&sig (HMAC, 5 min).

## Notifications ("commande prête")
- Triggered when an order becomes `ready` (staff click or agent auto-complete). Queued in `notification_jobs` (unique per order+event+channel → sent once), delivered by background worker (server.py job_worker, every 5 s, 3 retries).
- E-mail: Emergent managed Resend (EMERGENT_EMAIL_KEY, EMAIL_FROM_NAME=PrintDrop), only if customer gave an optional e-mail. Tracking link uses the origin the customer ordered from (`order.public_origin`).
- SMS: Twilio REST (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM_NUMBER). French numbers normalised to +33. Without keys → job `skipped` ("SMS non configuré").
- Customer can opt out (`notify=false`). Dashboard order sheet shows per-channel status.

## Local print agent (agent/printdrop_agent.py, guide agent/README.md)
- Pairing: dashboard `/dashboard/imprimantes` → single-use 8-char code (10 min) → `POST /api/agent/pair` → api key `pda_…` (sha256 stored, DPAPI on Windows). Revocable.
- Agent API (Bearer key, bound to one shop): heartbeat (printers + status), jobs/claim (atomic lease 120 s), jobs/{id}/report {lease_id, printing|printed|failed|requeue}.
- Jobs created ONLY when staff moves order pending→printing and the shop has an active agent; one `initial` job per order line (unique index). All lines printed → order auto `ready` (+ notifications).
- No duplicates: lease_id checked; printing job whose lease expires → `failed` (statut inconnu), never re-queued; agent local journal written before spooling. Reprint = manual, reason required, audited (`jobs:reprint`: owner/manager/operator). Pairing/printer settings: `devices:manage` (owner/manager).
- `--dry-run` = SIMULATION (virtual printer, files copied to disk). Real printing (SumatraPDF + Windows drivers) NOT hardware-tested.

## Printer alerts
- GET /api/shops/{id}/alerts (orders:read): agent_offline (active agent, no heartbeat 90 s), printer_offline (enabled printer of an online agent not `online`), job_failed (failed in last 24 h, no newer job for that line, order still open). Red banner on /dashboard (polls 10 s); job alert opens the order.

## Paper stock (low-paper reminder)
- shops.paper_stock {size: {sheets, set_at}}, shops.paper_alert_pct (default 80). GET/PUT /api/shops/{id}/paper-stock (PUT perm paper:manage = all staff roles; null removes a size; setting a value resets the counter from now).
- Used sheets = sheets of non-cancelled orders created since set_at (print lines of that size; photocopies count as A4). level ok/low (≥ alert %)/out → `low_paper` alert in the orders-page banner + "Stock papier" strip with "Mettre à jour".

## Pricing v2 (shops enter TTC prices; VAT from platform settings)
- shops.pricing: print{size:{bw,color,active}}, duplex_discount_pct, photocopy{bw,color,active}, scan_cents, min_order_cents,
  services[{id,name,category typing|binding|lamination|custom,unit page|unit|document,price_cents,price_from,description,active}],
  rules[{id,name,min_pages,discount_pct,active}] (volume discount on print, best one), discounts[{id,name,code|null,kind percent|fixed,value,min_order_cents,active}] (one per order, most advantageous of auto + promo code).
- Engine lib/pricing.py finalize(): lines → rule → discount → minimum complement → HT/VAT split (vat_rate_bp, 2000=20 %). Quote/Order carry total_ht_cents, vat_cents, vat_rate_bp, discount_cents.
- Public view lib/pricing.public_pricing hides inactive items & promo codes. Endpoints: PUT /api/shops/{id}/pricing (ids server-assigned), GET /api/shops/{id}/pricing/export (CSV TTC/HT), POST /api/shops/{id}/pricing/copy-from/{src} (same tenant only).
- Example prices (new shops + untouched shops migrated): A4 0,10/0,50 · A3 0,25/1,00 · scan 0,20 · saisie 3,00/page · plastification A4 2,00 · reliure dès 2,00.

## SaaS subscriptions (Stripe Checkout, manual renewal)
- plans collection (starter 19 € HT/mois, pro 39 €, business 79 €; yearly ×10), editable by super-admin: PUT /api/admin/plans/{code}. Limits max_shops/max_staff enforced (402).
- platform_settings (id=global): shop_vat_rate_bp, subscription_vat_rate_bp, trial_days 14, grace_days 7, seller identity for invoices. GET/PUT /api/admin/settings.
- organizations.subscription {plan_code, period, status trialing|active|past_due|expired|canceled (effective status computed from dates), trial_ends_at, current_period_end, granted_by_admin}. Register → 14-day trial. Expired/canceled → portal stops accepting orders. Admin: PATCH /api/admin/organizations/{id}/subscription (grant = no invoice, audited).
- Owner (billing:manage): GET /api/billing, POST /api/billing/checkout → invoice pending (recorded first) + Stripe Checkout Session (EUR, TTC amount computed server-side, metadata invoice_id/org_id) → redirect; success/cancel return to /dashboard/abonnement?facture={id}. POST /api/webhook/stripe: body never trusted, only names a checkout.session id → status ALWAYS re-fetched from Stripe, amount/currency/metadata checked, paid applied once (sequential number PD-YYYY-NNNNNN, period extended); expired → invoice expired. GET /api/billing/invoices/{id} also re-syncs pending invoices. Key = STRIPE_API_KEY (sk_live_ → live, sk_test_ → test). Without it: checkout 503, nothing simulated. Mollie removed.
- Cron subscriptions-sweep 08:00 Paris (.emergent/crons.yml) → persists statuses + reminder e-mails (J-3, expiry).
- Migrations: backend/migrations/runner.py (001_pricing_v2, 002_subscriptions), auto at startup, `python -m migrations.runner`. Demo orgs: subscription granted_by_admin until +1 year (seed).

## Daily report
- GET /api/shops/{id}/reports/daily?day=YYYY-MM-DD (reports:read = owner, manager; Europe/Paris day): revenue (cash/card), orders, pages N&B/couleur, sheets, photocopies, scans, agent jobs, unpaid, avg basket, 24 hourly buckets, busiest_hour. Page /dashboard/rapports (bar chart, day navigation).
- Nightly e-mail 21:00 Europe/Paris via platform cron `.emergent/crons.yml` → POST /api/cron/daily-report (Bearer WEBHOOK_CRON_SECRET, idempotent by X-Webhook-Id, work backgrounded). One e-mail per org per day (report_emails unique) to the owner account. Setting `organizations.report_email` (GET/PUT /api/reports/settings, manage = owner). "Envoyer maintenant" = POST /api/reports/email-now. Seeded demo orgs have report_email=false (fictitious owner addresses).

## Seed (python backend/seed.py, idempotent)
- Shops: `cybercafe-bastille` (org CyberCafé Bastille SARL), `copyprint-bellecour` (org CopyPrint Lyon). Default pricing A4 N&B 0,15 €, A4 couleur 0,60 €, duplex -10 %, photocopie 0,10/0,50 €, scan 0,20 €.
- No seeded orders. Accounts in memory/test_credentials.md.

## Tests
backend/tests/test_pricing_billing.py — pricing engine, promo hiding, server prices, CSV, tenant isolation, plans/settings admin, no simulated payment, forged webhook, trial/limits, migrations.
backend/tests/test_reports_alerts.py — report counts, perms/isolation, alerts, cron auth/idempotency.
backend/tests/test_agent_notify.py — pairing, agent isolation, leases, no duplicates, requeue, reprint, auto-ready, notification queue.
backend/tests/test_stage1.py — auth, pricing, upload validation, token binding, tracking, tenant isolation, role limits, lifecycle, double-payment guard, signed links, super-admin scope, suspension.

## Printers & devices v2 / direct printing (see docs/ETAT_ET_DEPLOIEMENT.md)
- printers: + display_name, connection_type (usb|wifi|ethernet|network|virtual|unknown; Windows only knows "network" → owner confirms Wi-Fi/Ethernet), manufacturer, model, ip_address, port_name, driver_name, capabilities {paper_sizes, color, duplex}.
- agent_commands (discover_usb, discover_network, add_network_printer, test_connection, test_page): queued → delivered in heartbeat response (sent) → agent posts result (done/failed); expired after 3 min.
- shops.printer_rules [{paper_size|any, color|any, printer_id}]; pick_printer: manual > rule > default > first usable; check_printer blocks offline/disabled/unsupported format/colour/duplex.
- POST /api/orders/{id}/print-direct (« IMPRIMER DIRECTEMENT », orders:update): dry_check or create one initial job per print line bound to printer_id; 409 on second call. Order pending→printing.
- Job statuses: queued, claimed (delivered to agent), spooled (Windows spooler), printing, printed (completed per driver — not physical proof), failed, retry_wait (requeue, retried after 30 s), cancelled.
- Owner alert e-mails (owner_alerts dedupe): printer online→offline, agent silent 3 min. Demo orgs: dashboard only.
- Word .docx upload → LibreOffice PDF (preview only; production lacks soffice → French error).
- Agent v0.2 (agent/printdrop_agent.py): tkinter pairing window, --background autostart, DPAPI key, private tmp cleanup, spool monitoring; --dry-run = SIMULATION. Installer: agent/installer/printdrop.iss + .github/workflows/windows-agent.yml.
- Tests: backend/tests/test_printers.py (uses a freshly registered org for isolation).

## Agent release (installer link, version, update notices)
- db.platform_settings {id:"agent_release", url, version, notes, updated_at}; fallback env AGENT_DOWNLOAD_URL / AGENT_VERSION.
- GET/PUT /api/admin/agent-release (super-admin; url must be https and end in .exe, or "" = download off; version x.y.z). Audited as platform.agent_release.
- GET /api/agent-download (tenant) → {available,url,version,notes}; Devices page « Télécharger l'agent » button.
- AgentOut.update_available / latest_version: active agent with readable version older than latest → notice + badge on Imprimantes page.
- GitHub workflow signs PrintDrop.exe + installer with signtool when repo secrets WINDOWS_CERT_PFX_BASE64 / WINDOWS_CERT_PASSWORD exist; otherwise unsigned build + warning. Publishes Release agent-v<version> with stable PrintDrop-Setup.exe.
- Tests: backend/tests/test_agent_release.py.

## Brand v2 (official logo) — LIVE (approved)
- Assets: brand/build_brand.py → frontend/public/brand/ (SVG + PNG: light, dark, mono, icon, app icons, favicons in brand/favicon/, OG image). Source: brand/source/logo-original.webp (already transparent).
- Config: src/lib/brand.ts (BRAND, COMPANY — address « OREGRES » to verify, SIREN 800646697; COMPANY_PENDING = missing legal info, rendered « À compléter »).
- Theme: brand tokens are non-inline @theme vars; <html class="brand-v2"> (index.html) applies the official palette everywhere. Public site: / (LandingV2), /contact, /mentions-legales, /confidentialite, /cgu, /cookies. Old /apercu/* links redirect. Company: ORGÈRES, R.C.S. Rennes 800 646 697.
- New API: GET /api/public/plans, POST /api/public/contact (stores db.contact_messages, emails CONTACT_EMAIL=contact@printdrop.fr, honeypot + 5/h/IP).

## Privacy: no downloads, selected pages only, retention
- POST /api/orders/{id}/documents/{doc}/link → 403 (downloads disabled; print only via « IMPRIMER DIRECTEMENT »).
- Agent fetches GET /api/agent/jobs/{job_id}/file?lease=… (agent key + own active lease): PDF reduced to the customer's page_range (pypdf, in memory); job.pages renumbered 1..n.
- lib/retention.py: on picked_up/cancelled → purge_order (files deleted, documents.status=purged, customer_name « Client anonymisé », phone/email/note cleared, order.purged_at). Hourly cron /api/cron/retention also purges orders older than 7 days and orphan uploads > 24 h. Amounts/status kept for reports.
- crons.yml fixed: all entries use `cron:` (subscriptions-sweep previously used the invalid `schedule:` key).
- Tests: backend/tests/test_retention_pages.py.

## Contact inbox & legal cleanup
- GET /api/admin/contact-messages (platform:read, newest first, IP hidden), PATCH /api/admin/contact-messages/{id} {handled} (platform:manage, audited platform.contact_handled). UI: SuperAdmin « Messages du site » (À traiter / Démos / Tous, reply by mailto, mark handled).
- Legal pages: owner asked NOT to show legal form, capital, VAT, publication director, hosting provider, nor a recipients/subprocessors section — removed (not placeholders).

## Retention countdown, message badge, Word on prod, footer
- OrderPublicOut.documents_delete_at / documents_days_left (created_at + RETENTION_DAYS, server clock) on create + track; Tracking page « N jours avant la suppression automatique ».
- SuperAdmin header « Messages » badge (unhandled count, polled 30 s, toast on new arrival) → #messages-du-site.
- Word → PDF: lib/storage.convert_docx → ConvertAPI EU (CONVERTAPI_TOKEN, CONVERTAPI_BASE_URL default https://eu-v2.convertapi.com, StoreFile=false, in-memory) when the token is set; otherwise local LibreOffice (preview). French errors on 401/403/5003.
- Footer « Informations » column: Contact link only (legal pages still reachable by URL, no longer linked).

## Print workflow v3 (brief A–L) — supersedes "no downloads" and "7-day / anonymise" rules
- Pickup/order code: 4 digits, unique among in-progress orders (orders.active_code + partial unique index; migration 003_pickup_codes dropped the old unique `code` index). Legacy PD-XXXXXX codes still tracked.
- Customer contact: phone and email optional (name required). Tracking: code alone if the order has no phone, code + phone otherwise; 30 lookups / 10 min / IP.
- QuoteLine.document_pages + selected_pages (customer order preserved, duplicates removed); price = selected pages × copies.
- Staff (documents:read, cookie session) GET /api/orders/{id}/documents/{doc}/file?variant=original|print&disposition=attachment|inline — print = in-memory PDF of selected pages. POST …/link returns that URL. Never creates a print job.
- No automatic printing: status changes never enqueue jobs; printing only via « IMPRIMER DIRECTEMENT » (confirmation step) or « Imprimer… » (system print dialog in a hidden iframe).
- Pickup: picked_up requires confirm_code == order code (QR on ticket encodes it); mismatch → 409 + audit order.pickup_mismatch.
- Retention: files deleted only when picked_up/cancelled (lib/retention.py); order data incl. name/phone/email kept; failures logged + retried by hourly cron; old links → 410.
- Pickup ticket (components/PickupTicket.tsx): official logo, 4-digit code, QR, shop, prints alone (.pd-print-area).

## Counter flow v4
- Customer portal « Services au comptoir »: photocopies N&B/couleur removed; public quote/order with photocopy_* > 0 → 422 (photocopy pricing still editable in Tarifs, used at the counter only).
- Order sheet: « Étape 1 — Statut de la commande » then « Étape 2 — Mode de paiement » (Espèce / Carte), payment disabled while status is pending.
- Orders page « Code client » scan box → GET /api/shops/{shop_id}/orders/by-code/{code} (tenant-scoped, in-progress order first). The scanned/confirmed code is kept for that order in page state (one transaction); pickup reuses it instead of prompting again; next scan replaces it. Backend still requires confirm_code for picked_up.
- QR poster (Boutique & QR code) shows the official logo above the QR; pickup ticket already had it.

## Pickup receipt
- components/PickupReceipt.tsx shown in the order sheet once status = picked_up: logo, shop name/address, code, pickup date, lines, HT/TVA/TTC, payment method (Espèce/Carte), paid date. Print window opens once automatically right after pickup (user confirms), plus « Imprimer le reçu » button.
- lib/printElement.ts prints a single element in a clean hidden iframe (app styles copied, 72 mm for the receipt, 12 cm for the pickup ticket) — used by receipt and pickup ticket.
- i18n: method.cash « Espèce », method.card_terminal « Carte ».

## Counter services v5: Photocopie & Scan (dashboard « Comptoir », /dashboard/comptoir)
- Tabs: Impression depuis le téléphone (→ Commandes) · Photocopie · Scan document. No customer account/code needed; staff session + tenant scope authorise everything.
- Photocopy: POST /api/shops/{id}/counter/copy/quote and /counter/copy (CopyIn: color, A4/A3, duplex, originals, copies). Order service="copy", status printing → agent clicks « Copies sorties du copieur » (ready) → pay Espèce/Carte → « Terminer » (picked_up). Copy is made with the copier's own Copy button (Windows drivers expose no copy function); never auto-marked done.
- Scan: scan_sessions + scan_pages (temp JPEGs). POST /shops/{id}/scan-sessions, POST /scan-sessions/{id}/scan (agent command "scan" via WIA, 409 if agent offline / already scanning), agent POST /api/agent/scan-sessions/{id}/pages, staff import fallback POST /scan-sessions/{id}/upload, PATCH/DELETE pages (rotate/remove), GET page image, POST /finalize (one PDF or single JPG, idempotent) → order service="scan", status ready, delivery_token. Raw pages deleted at finalize; abandoned sessions after 24 h.
- Delivery: public /scan/:token page, GET /api/public/scans/{token}(/file) (402 until paid, 410 after deletion); first download → status "delivered" + scan_downloaded_at; POST /orders/{id}/scan-email.
- Retention: picked_up/cancelled → files deleted at once; delivered scans 24 h after first download; undownloaded scans kept.
- Pickup: customer code NO LONGER required for authenticated staff (confirm_code ignored); scan box only finds the order. Payment idempotent (409 on second).
- Agent v0.3.0: WIA scanning (flatbed / feeder), scanners listed in heartbeat. UNTESTED on real hardware.
- Tests: backend/tests/test_counter.py.

## Clôture de caisse
- GET /api/shops/{id}/reports/cash?day=YYYY-MM-DD (reports:read, Europe/Paris day): payments split cash / card_terminal / other, totals, every payment (time, order code, service, method, amount). 422 future day, 404 other tenant.
- Reports page « Clôture de caisse » card (components/CashSummary.tsx), same day picker, live refresh today, « Imprimer la clôture » via printElement (logo + shop + date header).
- Tests: test_counter.py::test_cash_summary_by_method.

## Document storage (fix "Fichier supprimé" on print)
- Root cause (prod RCA): files were written to the container's local disk (STORAGE_DIR), which is per-replica and wiped on each redeploy → documents still referenced in Mongo were missing → 410 "Fichier supprimé" when staff opened/printed.
- Now: lib/storage.save_file/read_file/delete_file (async) store bytes in MongoDB GridFS (bucket `files`, key `gridfs:<ObjectId>`), shared by all replicas and persistent. Legacy local-disk keys are still readable when present.
- Lifecycle: original kept until order picked_up/cancelled (lib/retention.purge_order); print-ready PDF (selected pages only) built in memory on each request. Deletion idempotent, retried hourly, order/payment/history kept.
- Test: backend/tests/test_document_lifecycle.py (wipes local disk, 4-page PDF, 1-1 / 1-2, agent print, pickup deletes only that order).
- Lost files (pre-fix uploads): GET /api/orders/{id}/documents/health → per-document `available` (file really in storage). Order sheet (OrderPrintTools) shows an amber "fichier perdu" box with « Demander au client de renvoyer » → POST /api/orders/{id}/request-resend (orders:update): e-mails the customer (and SMS if Twilio configured) a link to the shop upload page /s/{slug}, stores order.resend_requested_at (button becomes « Relancer le client »), returns the link for staff to copy. 409 if nothing is lost or order finished. Customer's re-upload creates a new order; staff cancel the old one.

## Printer integration v2 (agent 0.4.0)
- « Ajouter une imprimante » (PrinterManager): POST /api/shops/{id}/printers/discover-all → agent `discover_all` returns {installed (Windows queues), network (TCP 9100/631/515 + IPP printer-make-and-model), usb_missing_driver (PnP errors)}. « Connecter cette imprimante »: installed → POST /printers/connect (enable + test_connection); network → POST /printers/install kind=network (Add-Printer -IppURL, driverless Microsoft IPP class driver; UAC elevation if needed) then connect; USB w/o driver → install kind=usb (pnputil /scan-devices). Failure → DriverGuide with official manufacturer link only. Manual IP config kept under « Configuration avancée ».
- Printer status « Prête » only when online AND verified_at (set by a successful test_connection command result). Buttons: Renommer, Reconnecter (test_connection), Tester l'imprimante (test page), défaut, activer, supprimer, Actualiser. French fix hints per Windows status.
- Automatic photocopy: POST /shops/{id}/counter/copy with printer_id → order service=copy, status printing, total 0, copy_job{state running}; agent command `copy` (WIA scan original → PDF via Pillow → Sumatra print N copies → spool wait). Result → done (pages = scanned × copies, priced with photocopy bw/color, status ready) only if spool confirmed & copies complete; otherwise needs_confirmation → staff POST /orders/{id}/copy/confirm {originals, copies} (0 = cancelled, free). Nothing scanned → failed + cancelled, no charge. Payment refused (409) until copy_job.state=done. Agent silent 30 min → expire_copy_commands (worker). Refused if printer offline/agent offline/no scanner/feeder missing/one copy already running. Manual copy (copier's own button) kept as fallback when automatic is unavailable.
- Scan: duplex option (feeder) and feeder/glass shown only per agent scanner_caps (WIA 3086). Pricing: scan_cents = N&B, scan_color_cents = couleur. Scan file deleted right after the customer's first download (retention SCAN_GRACE=0 + purge in /public/scans/{token}/file). Status chips: Scan en cours → Scan terminé → Paiement effectué → Document disponible → Document récupéré.
- Tests: backend/tests/test_auto_copy.py. Real hardware NOT tested (no Windows machine in this environment).
- Live copy progress: agent POST /api/agent/commands/{id}/progress {phase scanning|printing, scanned_pages, printed_pages (Windows spooler PagesPrinted), total_pages} → order.copy_job.phase/progress_*; also refreshes agent last_seen_at. Counter shows « Pages numérisées » and « Pages imprimées (selon Windows) x / total » with a bar, polling every 1.5 s while running.

## Windows installer publishing
- Build: .github/workflows/windows-agent.yml → job build (PyInstaller + SumatraPDF + Inno Setup, SHA256SUMS) → job test on windows-2022 & windows-2025 (silent install with autostart task, files + HKCU Run check, `PrintDrop.exe --self-test report.json https://printdrop.fr` = deps/spooler/Sumatra/pairing refusal check, 10 s background start, silent uninstall) → job release (GitHub Release) only if every test passed. Cannot be built in this environment (ARM Linux).
- Hosting: Super-admin › Agent Windows › « Envoyer l'installateur (.exe) » → POST /api/admin/agent-release/upload (multipart, platform:manage; must be MZ + "Inno Setup" marker, ≥1 MB, ≤150 MB; version from filename) → GridFS; DELETE /api/admin/agent-release/file removes. Shops: GET /api/agent-download (available only when hosted file or external https .exe link) and GET /api/agent-download/file (signed-in tenant users, attachment). Hosted file wins over external link; version locked to the hosted file.
- Agent: autostart checkbox ticked by default (Inno task); `--background` when not paired opens the pairing window; pairing errors in French (network, TLS/clock, refused code).
- One-click agent update: Devices agent row « Mettre à jour en un clic » (devices:manage; shown when update_available, agent online, hosted installer) → POST /api/agents/{id}/update → command `self_update` {version, sha256, size_bytes}; 409 if no hosted installer / already up to date / agent < 0.4.0 / offline / update already running. Agent downloads GET /api/agent/installer (agent Bearer key), verifies SHA-256, ShellExecute runas installer `/VERYSILENT /CLOSEAPPLICATIONS` (UAC prompt; refusal reported). Inno: CloseApplications=force + [Run] `--background` runasoriginaluser when WizardSilent. Dashboard shows « Mise à jour vers vX… » until heartbeat reports the new version, then « À jour ✓ ».
- Install help: AgentSetupGuide.tsx on Devices page — animated 4-scene walkthrough (download, install with autostart, pairing code, add printer) with play/pause, step bar, prev/next, captions. It is an animation, not a screen recording.
- Installer now NSIS (agent/installer/printdrop.nsi + build_nsis.sh, buildable on Linux): Python 3.12 embeddable + Tcl/Tk (official tcltk.msi) + Windows wheels (requests, pywin32, Pillow) + SumatraPDF + agent script; x64 + Windows 10+ check; components: agent (required), autostart HKCU Run (ticked), desktop shortcut; finish page launches agent; silent `/S` = one-click update (waits, stops agent via %LOCALAPPDATA%\PrintDrop\agent.pid, keeps previous autostart choice, relaunches). Uninstaller removes files + Run key.
- Shipped build: backend/agent_dist/PrintDrop-Setup-0.4.0.exe (+ .sha256). lib/agent_release.bundled_installer() serves it (file_key "bundled:…") when no hosted upload and no external URL; precedence: uploaded file > external link > bundled. Agent DEFAULT_SERVER = https://printdrop.fr.
- CI (.github/workflows/windows-agent.yml): build with build_nsis.sh on Ubuntu, then install/self-test/start/uninstall on windows-2022 & windows-2025, release only if green. Not yet run (repo not pushed). Windows execution of the shipped .exe NOT verified in this environment.
- Update all PCs: POST /api/agents/update-all (devices:manage, whole organisation, every shop) → queues self_update on each outdated PC that can take it; returns {version, started[], skipped[] with French reason (offline, too old < 0.4.0, already running, no installer)}. Devices notice button « Mettre à jour tous les PC (toutes les boutiques) » + result panel (update-all-result).
- Signing prepared (not active, user chose unsigned for now): build_nsis.sh signs with osslsigncode when SIGN_PFX/SIGN_PASSWORD are set; CI uses secrets WINDOWS_CERT_PFX_BASE64 / WINDOWS_CERT_PASSWORD.
- Release-mutating backend tests live in ONE module (tests/test_agent_release.py) to avoid xdist races on the global release document.

## Agent Windows v0.5.0 (window redesign)
- agent/printdrop_gui.py (Tk, shipped next to printdrop_agent.py + printdrop-logo.png): navy header with logo, version and status pill; pairing screen (3 steps, large code field, French inline errors, threaded pairing, advanced server field); dashboard cards (connexion + last sync, boutique, PC), printers table (connection, Prête/error detail, test page, open dashboard « Ajouter une imprimante », Windows settings), scanners (vitre/ADF/recto-verso), recent activity (print jobs + dashboard commands), footer (autostart checkbox HKCU Run, Ouvrir PrintDrop, Journal, Dissocier, Quitter). Banner for offline (auto-retry with backoff) / revoked (« Associer de nouveau »).
- Single instance via 127.0.0.1:47813 (2nd launch shows the running window); `--background` = same app hidden; closing the window hides it; `--demo` = simulation backend.
- Agent loop no longer dies on unexpected errors (logged, backoff); revocation handled (no SystemExit in thread). Self-test adds « window » check.
- Linux check script used: /tmp/agent_e2e.py (Xvfb): bad code, server down, pairing, single instance, dashboard sees agent + printers, command activity, backend outage → reconnection, revocation banner.
- Shipped installer: backend/agent_dist/PrintDrop-Setup-0.5.0.exe (unsigned; publisher « PrintDrop » in version info). Google tag GTM-N4FZ258T added right after <head> in frontend/index.html.
- Google Ads tag AW-18568534367 in frontend/index.html (before </head>, alongside GTM-N4FZ258T). Purchase conversion: Billing return page fires gtag('event','conversion',{send_to, transaction_id: invoice number, value TTC, EUR}) once per paid invoice (localStorage guard) when GET /api/public/tracking returns ads_purchase_send_to (backend env GOOGLE_ADS_PURCHASE_SEND_TO; empty = no event).

## v0.5.1 fix — « double-clic : rien ne se passe » (0.5.0)
- Root cause: the installed app runs on Python's embeddable distribution; its python312._pth replaces sys.path and does not include the script folder. 0.5.0 moved the window into printdrop_gui.py → `import printdrop_gui` raised ModuleNotFoundError → pythonw.exe (no console) exited silently. Reproduced on Linux with `python -I` on the files extracted from the 0.5.0 installer.
- Fix: `..` added to python312._pth (build_nsis.sh) + printdrop_agent.py inserts its own folder in sys.path; unhandled startup errors now write %LOCALAPPDATA%\PrintDrop\crash.log and show a Windows MessageBox. CI (windows-agent.yml) now launches the app like the Start-menu shortcut and requires a window titled « PrintDrop… ».
- Shipped: backend/agent_dist/PrintDrop-Setup-0.5.1.exe (0.5.0 removed). Check script: /tmp/e2e051.py (runs the extracted 0.5.1 files with python -I under Xvfb).
- Google Ads: lib/tracking.ts reportConversion("signup"|"purchase") — signup on Register success (env GOOGLE_ADS_SIGNUP_SEND_TO), purchase on paid invoice (GOOGLE_ADS_PURCHASE_SEND_TO); needs full « AW-…/label », skipped otherwise.

## Marketing site (homepage v3)
- Editable values in ONE file: frontend/src/config/site.ts (WhatsApp, phone, Plausible domain, OG image, agent screenshot, startup time FAQ answer, testimonials[], shops[] — social proof hidden while both empty, demo shop). Plan prices come live from GET /api/public/plans (Super-admin › Offres).
- Homepage: hero (Essai gratuit / Essayer le portail client / Réserver une démo de 15 min → #demo), benefit strip, Comment ça marche, Pourquoi PrintDrop, Fonctionnalités, Démo QR, Impression automatique (agent version from GET /api/public/agent-version), Tarifs (+ counter-payment note + /roadmap link), FAQ (8), #demo form.
- Demo form → POST /api/public/contact kind=demo {name, business, city, email, phone?, message?} → stored in contact_messages + e-mail to CONTACT_EMAIL. kind=contact still needs subject ≥2 + message ≥10.
- /roadmap page (Disponible / À venir). Footer: Contact, Feuille de route, Mentions légales, Confidentialité, CGU.
- PoweredBy line on /s/<slug> and /suivi → /inscription?ref=portal.
- Plausible (lib/analytics.ts) loads only if plausibleDomain set; events: Signup CTA, Demo Request, WhatsApp Click, Signup Completed.
- public/robots.txt, public/sitemap.xml.

## ProDocOnline-style AI documents (customer portal)
- /s/<slug>: two choices — « Imprimer un document existant » (unchanged upload) or « Créer un document avec l'IA » (AiDocCreator dialog).
- 12 templates (lib/ai_docs.py, names mirror ProDocOnline): CV professionnel, Lettre de motivation, Lettre de démission, Lettre administrative, Facture, Devis, Lettre commerciale, Proposition commerciale, Business plan, Lettre de réclamation, Attestation simple, Contrat simple. Link to full catalogue https://prodoconline.com/documents.
- GET /api/public/shops/{slug}/ai-docs/templates; POST .../generate {template, values} → {title, body} (Claude claude-sonnet-5-5 via EMERGENT_LLM_KEY, 15/IP/hour, never invents facts → "[à compléter]"); POST .../finalize {template,title,body} → reportlab A4 PDF stored as a normal uploaded document of THAT shop (source=ai) → DocumentUploadOut; portal adds it to the cart (same shop/QR session, pricing, printers, payment). Free for customers.
## Plans = PRINTER 1 / 3 / 10
- Plan limit (stored field max_shops, value 1/3/10) now counts ENABLED printers of the org (enforced on printer connect + plan checkout 409); shop creation no longer limited. Features relabelled by migration 004. printer_label → "PRINTER n" shown on tracking (OrderPublicOut.printer_plan), dashboard order sheet (OrderOut.printer_plan || MeOut.printer_plan), super-admin.
## Sessions
- No expiry: JWT without exp + sv (users.session_version). Cookie max_age 400 days renewed on every /auth/me. Logout increments session_version (revokes all that user's sessions) and clears cookie.
## Super-admin Agent profile
- Agent = shop org (owner), Super Agent = super-admin. List shows agent name/company/email/phone/registration/status/PRINTER/docs/orders/payments/revenue; name links to /superadmin/agents/:orgId.
- GET /api/admin/organizations/{id}/details (platform:read; every query scoped to org_id; audited platform.org_view): company info, shops, staff, documents, payments + summary (only counter payment records exist: failed/refunds = 0; pending = open unpaid orders), orders, customers (grouped from orders, no customer accounts), activity (audit_logs). POST /api/admin/organizations/{id}/documents/{doc}/link → 5-min signed link, doc must belong to that org (404 otherwise), audited platform.document_view.
## Agent profile fields, AI usage, admin search
- organizations.phone / .siret: GET/PATCH /api/org/profile (PATCH owner-only billing:manage; SIREN 9 or SIRET 14 digits). Card « Entreprise » on /dashboard/boutique. Shown on super-admin list (Téléphone) and Agent page.
- GET /api/org/ai-docs/usage → {created, in_orders, printed, since} for the current month (APP_TZ month start); card on /dashboard (Commandes). printed = AI doc in an order with status ready/picked_up.
- GET /api/admin/organizations?q= — server-side search (company, Agent name/e-mail, phone, SIRET; regex-escaped, 200 max) + search box on /superadmin.

## Studio de création graphique IA (/dashboard/studio, perm orders:update to create; pricing:edit for studio prices)
- 10 categories (lib/studio_catalog.py): business_cards, flyers, leaflets, brochures, posters, menus, stationery, stickers, tickets, stamps — formats (mm), bleed/safe, relevant options; custom size allowed. 8 template styles (build_template = template library AND AI fallback), editable elements only (text/rect/ellipse/line/triangle/star/image/qr), units mm, fontSize pt.
- Wizard (StudioWizard): specs → info (pre-filled from shop branding) + style + prompt → « Générer 3 propositions IA » (Claude claude-sonnet-5-5 JSON layout, sanitised; on failure → templates) or « Partir d'un modèle » → creates design → editor.
- Editor (StudioEditorPage, react-konva 19.2, lazy-loaded): drag/resize/rotate, text/font/size/colour/align, shapes, images upload, AI image (Gemini gemini-3.1-flash-image-preview, stored as asset), QR, duplicate/delete/front/back, align to page, undo/redo (Ctrl+Z), zoom, pages (Recto/Verso/Pages), background, warnings (overflow, safe area, <150 dpi, [à compléter], <6pt).
- Print preview (BAT): dimensions, bleed/trim/safe guides, warnings, PDF downloads (product: bleed + crop marks; sheet: A4/A3 imposition N-up with crop marks, verso mirrored), approve (any later edit resets to draft), « Créer le travail d'impression » → normal pending order in Commandes (source=studio, document=sheet PDF, line copies = sheets) — NEVER sent to a printer automatically.
- PDF: reportlab vector text (TTF Poppins/Montserrat/Playfair/Lora in backend/assets/fonts + Helvetica/Times), vector shapes/QR, RGB (no CMYK claimed).
- Pricing: shops.studio_pricing.categories[code] {enabled, rules[{paper,sides,color,min_qty,unit_cents,per_m2}], finishes{option:cents}}; estimate = best matching rule (highest min_qty) × qty + finishes; none → agent types amount. No default prices.
- Branding: shops.studio_branding (name, address, phone, email, website, colors, logo_asset_id). Assets: studio_assets (GridFS), GET /api/studio/assets/{id} org-scoped.
- AI usage cap: studio_usage per org per UTC day, STUDIO_AI_DAILY_LIMIT (default 100) shared by concepts + images; 429 when reached.
- All studio queries scoped by org_id (+shop via shops.org_id); other orgs get 404.

## Studio starter prices + customer design requests
- « Tarifs du studio » › Démarrage rapide (StarterPrices): pack prices for business cards (Recto/R-V × 100/250/500), flyers A6/A5/A4 recto × 100/250/500 + R-V % surcharge, posters A3–A0 per poster + custom €/m² → converted into rules (unit_cents is now float: pack price / qty), replacing the rules of those 3 categories only (finishes kept). Rules now have format_code ("" = any); matching prefers highest min_qty, then format-specific.
- Customer design requests (routers/design_requests.py, collection design_requests): portal card « Commander une carte de visite ou un flyer » → POST /api/public/shops/{slug}/design-requests (multipart: data JSON + up to 3 images, 10/IP/hour, honeypot) → private link /creation/{id}?t=token (only sha256 stored; extra_token_hashes for e-mailed links). Price on request only.
- Shop: Studio › « Demandes clients » — start (creates studio design pre-filled with texts + first image as logo, request_id on the design) → edit → send-proof {price_cents} (snapshots pages/specs, e-mails a fresh link if customer e-mail given) → customer approves (snapshot becomes the design, status approved) or asks changes (comment) → « Créer la commande » = existing studio print-job (uses request price + customer name/phone; request → ordered with order_code). Statuses: new, in_progress, proof_sent, changes_requested, approved, ordered, cancelled. All shop routes org-scoped (404 otherwise).
