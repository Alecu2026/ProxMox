# Proxmox Monitor

Dashboard unic pentru toate mașinile virtuale (QEMU) și containerele (LXC) din unul sau mai multe servere Proxmox.

- **Toate mașinile într-o pagină** (carduri sau tabel, căutare, filtre, sortare după gravitate); click pe o mașină → detalii complete.
- **Detalii**: CPU, RAM, disc pe fiecare partiție (prin QEMU guest agent), rețea, I/O, grafice în timp, task-uri Proxmox, jurnal.
- **Alerte** cu praguri editabile din UI (implicit disc 75 / 85 / 95 %, RAM 85 / 92 / 97 %, CPU susținut), histerezis (fără „clipit” pe prag), mașină căzută, guest agent care nu răspunde, nod offline, server Proxmox inaccesibil, task eșuat (cu coada log-ului Proxmox).
- **Notificări**: toast + sunet + notificări de browser; opțional Telegram / webhook (rulează 24/7 pe server, chiar dacă pagina e închisă).
- **Jurnal** per mașină și global: filtrare, căutare, export TXT/JSON, **Șterge jurnalul** (nu afectează incidentele salvate).
- **Incidente salvate**: erorile și alertele critice se salvează automat (prima apariție, **ultima eroare**, număr de apariții, rezolvat la), cu recunoaștere/ștergere/export CSV-JSON.
- Pe fiecare mașină: **ultima citire reușită**, **ultima eroare**, ultima schimbare de stare.

## Securitate cont: 2FA (TOTP), schimbare parolă, limitare de încercări

- **2FA cu aplicație de autentificare** (Google Authenticator, Authy, 1Password, Microsoft Authenticator): butonul **Securitate** din antet → „Activează 2FA” → scanezi codul QR → confirmi cu un cod de 6 cifre. Primești **10 coduri de recuperare** (de unică folosință, afișate o singură dată). La login, după parolă ți se cere codul.
  - TOTP conform RFC 6238 (SHA-1, 6 cifre, 30 s, toleranță ±1 pas); **un cod nu poate fi refolosit** (anti-replay).
  - Secretul TOTP e criptat în baza de date cu `AUTH_SECRET`; codurile de recuperare se păstrează doar ca hash.
  - **Dezactivarea** 2FA cere parola **și** un cod; la fel schimbarea parolei dacă 2FA e activ.
- **Schimbarea parolei** din același dialog. Parola și regulile pentru ea nu au fost modificate (fără cerințe noi de lungime). După schimbare (și după dezactivarea 2FA) **toate celelalte sesiuni sunt deconectate**.
- **Rate limiting** (în memoria procesului; se resetează la repornire):

  | Ce | Limită |
  |---|---|
  | Login | 6 încercări / 10 min per IP+cont, 10 / 10 min per cont, 30 / 10 min per IP → 429 cu `Retry-After` |
  | Cod 2FA | 5 coduri greșite per verificare, 10 / 10 min per cont, 30 / 10 min per IP |
  | Schimbări de cont (2FA, parolă) | 15 / 10 min per cont |
  | API (citiri) | 900 / min per cont |
  | Acțiuni (POST/PUT/DELETE) | 120 / min per cont |
  | Agenți | raport 120 / min și poll 90 / min per mașină, rezultate 300 / min; înregistrare 30 / 10 min per IP |

- În spatele Caddy, IP-ul clientului vine din `X-Forwarded-For`. Dacă expui aplicația direct, un atacator poate falsifica acel antet și ocoli limita „per IP” (rămân limitele per cont).
- Antete: `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Strict-Transport-Security` (HSTS, relevant pe HTTPS).
- Contul se creează la prima pornire din `SEED_USER_EMAIL` / `SEED_USER_PASSWORD` (`.env.local`); schimbarea ulterioară a parolei se face din aplicație.

## Mașini cu agent (recomandat): mașina doar trimite date, tu controlezi de la distanță

Proiectul rămâne la tine (local sau pe un VM); în fiecare mașină rulează un **agent mic în bash** (`agent/pvmon-agent.sh`, fără dependențe în afară de `curl`, `openssl`, `awk`) care:

- **trimite** la fiecare 10 s: CPU, RAM (din `MemAvailable`, fără cache), partiții, rețea, disc I/O, încărcare, top procese, servicii systemd căzute, erori din jurnal, „repornire necesară”;
- **primește** comenzi printr-o conexiune long-poll deschisă de el (conexiunile pornesc mereu din mașină spre dashboard → merg prin NAT/firewall, **nu se deschide niciun port**).

**Un singur script pe mașină, atât:** în dashboard apeși **Adaugă mașină**, dai un nume și adresa dashboard-ului așa cum o vede mașina. Primești fie o linie de rulat, fie **un singur fișier** (butonul „Descarcă scriptul” / „Copiază scriptul întreg”) pe care îl pui pe mașină și rulezi cu `sudo bash fișier.sh`. Scriptul are agentul inclus și face tot: instalează agentul, îl înregistrează, pornește serviciul, limitează jurnalul, adaugă curățare săptămânală și instalează QEMU guest agent dacă mașina e o VM QEMU/KVM. Detalii: copiezi linia afișată
(`curl -fsSL "http://…/api/agent/install?code=…" | sudo bash`) și o rulezi pe mașină. Codul e de unică folosință și expiră în 15 minute. Mașina apare singură.
Prima mașină reală scoate aplicația din modul demo.

**Acces de la distanță:** mașinile trebuie să poată deschide adresa dashboard-ului. Variante: aceeași rețea (IP-ul calculatorului tău), **Tailscale/WireGuard** (recomandat), sau HTTPS public
(`scripts/vm/install-dashboard.sh --domain exemplu.ro`). Pe HTTP simplu, tokenul și datele circulă necriptat (comenzile rămân semnate).

**Ce poți face de aici pe o mașină cu agent:** repornire / oprire curată, diagnostice (procese, erori, OOM, fișiere mari, servicii eșuate), curățări de spațiu, jurnal / status / repornire pentru un serviciu căzut. Nu poate **porni** o mașină oprită (agentul rulează în ea) — pentru asta ai nevoie de hipervizor (Proxmox).

**Securitate:**
- autentificare cu token (în DB doar hash-ul); cheia de semnare a comenzilor e criptată în DB cu `AUTH_SECRET`;
- **fiecare comandă e semnată HMAC-SHA256**; agentul verifică semnătura, expirarea (max. 15 min), că id-ul nu a mai fost folosit și că **comanda e din catalog** (`lib/maintenance.ts`) — chiar dacă dashboard-ul ar fi compromis, agentul nu rulează altceva;
- comenzi libere (root) doar dacă le permiți explicit: `PVMON_ALLOW_CUSTOM=1` la instalare sau `ALLOW_CUSTOM=1` în `/etc/pvmon-agent.conf`;
- eliminarea unei mașini din dashboard îi invalidează imediat tokenul.

Modul **Proxmox (API)** rămâne disponibil pentru pornirea mașinilor oprite și pentru VM-urile fără agent; poți folosi ambele în paralel.

## Scripturi de instalare (în `scripts/`)

Rulează-le cu `bash`/`sudo bash` (au `--help` și `--dry-run`, care arată ce ar face fără să modifice nimic):

| Script | Unde rulează | Ce face |
|---|---|---|
| `scripts/proxmox/setup-token.sh` | pe **serverul Proxmox**, ca root | creează utilizatorul `monitor@pve` și token-ul `dash` (cu Privilege Separation), pune drepturile (`PVEAuditor`; cu `--actions` și `PVEVMAdmin`) și afișează linia `PROXMOX_SERVERS` gata de lipit în `.env.local`. `--rotate` regenerează token-ul. |
| `scripts/vm/install-dashboard.sh` | pe **VM-ul care găzduiește dashboard-ul** (Debian/Ubuntu), ca root | instalează Node 22 (dacă lipsește), utilizator `pvmon`, `.env.local` (interactiv), `npm ci`, `prisma db push`, build, serviciu systemd `pvmon` (pornește la boot), firewall ufw; `--domain exemplu.ro` adaugă HTTPS prin Caddy; `--update` actualizează; `--uninstall` elimină serviciul. |
| `scripts/vm/prepare-guest.sh` | **în fiecare VM Linux monitorizat**, ca root | instalează și pornește `qemu-guest-agent`, face jurnalul systemd persistent și limitat, activează logrotate, instalează o curățare săptămânală sigură; `--check` doar verifică starea. |

Ordinea recomandată: `setup-token.sh` (Proxmox) → `install-dashboard.sh` (VM dashboard; lipești linia generată când te întreabă de `PROXMOX_SERVERS`) → `prepare-guest.sh` în fiecare VM → în Proxmox activează la fiecare VM Options → QEMU Guest Agent, apoi oprește complet și pornește VM-ul.
Notă: build-ul descarcă fonturi și motorul Prisma, deci VM-ul dashboard are nevoie de acces la internet la instalare.

## Centrul de probleme

Tabul **Probleme** arată într-un loc tot ce nu e în regulă și cum se rezolvă:

- **Starea mașinilor:** coloane pentru *Căzute* (oprite neașteptat), *Oprite*, *Pornite recent (24 h)* și *Reporniri neașteptate*, cu „Pornește” direct din listă.
- **Probleme detectate:** mașină căzută, buclă de cădere, repornire neașteptată, disc plin **și prognoză de umplere** („se umple în ~3 ore”), CPU/RAM, agent QEMU care nu răspunde sau e dezactivat, backup eșuat (rămâne activ până la un backup reușit), storage indisponibil sau plin, nod offline, server Proxmox inaccesibil.
- **Fiecare problemă** are: *ce se întâmplă* (valori reale), *de ce este o problemă*, *ce a creat-o* (calculat din datele tale: vecinii de pe nod, RAM-ul nodului, ritmul de creștere, căderile din 24 h, eroarea din log-ul task-ului), *pași detaliați* și butoane **Rezolvă acum**:
  pornire/repornire/oprire, diagnostice (procese, erori de sistem, OOM, fișiere mari, servicii eșuate…), curățări de spațiu, activare agent, „reverifică acum”, recunoaștere. Rezultatul comenzii apare chiar în card.
- Aceleași carduri apar și în panoul fiecărei mașini („Probleme și soluții”).
- Acțiunile care modifică ceva cer confirmare; cele de doar citire rulează direct. Soluțiile care au nevoie de drepturi arată motivul când sunt indisponibile.

## Control: pornire, oprire și comenzi în VM

În detaliile unei mașini ai butoane **Pornește / Repornește / Oprește (curat) / Oprește forțat** (cu confirmare unde e risc) și secțiunea
**Întreținere**: raport de spațiu, curățare jurnal systemd, log-uri vechi, cache apt, /tmp, Docker prune și o comandă personalizată.
Toate acțiunile apar în jurnal (cine, ce, când, cu ieșirea comenzii). O oprire cerută din dashboard nu declanșează alerta „mașină căzută”.

- **Implicit aplicația doar citește.** Acțiunile se activează per server: `"allowActions": true` în `PROXMOX_SERVERS` + un token cu rolul **PVEVMAdmin**
  (pornire/oprire: `VM.PowerMgmt`; comenzi în VM: `VM.GuestAgent.Unrestricted` sau `VM.Monitor`, în funcție de versiunea Proxmox).
- Comenzile din VM folosesc **QEMU guest agent** (doar mașini virtuale; pe LXC Proxmox nu permite comenzi prin API, iar pornirea/oprirea merge).
  Acțiunile predefinite sunt pentru Linux; comanda personalizată rulează cu `/bin/sh -c` (Linux) sau `cmd.exe /c` (Windows), ca root/SYSTEM.
- Serverul rulează doar comenzi din catalogul `lib/maintenance.ts` (clientul trimite cheia, nu comanda) sau comanda personalizată confirmată de tine.

## Tehnologii

Next.js 16 · TypeScript · Tailwind CSS 4 · **Prisma + MongoDB** · **Chart.js** (grafice în timp, donut de stare, top utilizare).

## Pornire

```bash
cp .env.example .env.local   # completează DATABASE_URL, AUTH_SECRET, PROXMOX_SERVERS
npm install                  # generează și clientul Prisma
npm run db:push              # creează colecțiile pvmon_* (o singură dată; doar adaugă, nu șterge nimic)
npm run dev                  # sau: npm run build && npm start
```

Fără `PROXMOX_SERVERS` aplicația rulează în **mod DEMO** (date simulate; nu se salvează în baza de date).
În aplicație, butonul **Ghid** explică pas cu pas conectarea la Proxmox și cum se citesc alertele.

## Cum e făcută (rapid)

Serverul păstrează starea în memorie și citește Proxmox în fundal (`instrumentation.ts` → `lib/monitor.ts`); API-ul răspunde din memorie
(~ms), iar scrierile în MongoDB sunt grupate și asincrone. Browserul încarcă tot setul o dată și filtrează/sortează local; acțiunile
(recunoaște, șterge jurnal etc.) se văd instant, cu confirmare de la server în fundal.

## Baza de date

MongoDB prin Prisma (`prisma/schema.prisma`), doar colecții cu prefixul `pvmon_` (`pvmon_users`, `pvmon_events`, `pvmon_incidents`,
`pvmon_meta`, `pvmon_settings`). Aplicația nu citește și nu modifică alte colecții din aceeași bază.
Comenzi: `npm run db:inspect` (doar listează), `npm run db:studio` (Prisma Studio), `npm run db:push` (aplică schema).
Pentru teste folosește o bază separată (ex. `.../pvmon_test_db`) și șterge-o cu `node scripts/db-drop-test.mjs` (refuză orice altă bază).

## Deploy automat pe server (pm2 + GitHub)

Pe server rulează două procese pm2 (vezi `ecosystem.config.js`): aplicația (`proxmox-monitor`, portul din `PORT`, implicit **3007**) și `proxmox-monitor-autodeploy`,
care verifică GitHub-ul o dată pe minut. La un commit nou pe `main`: `git pull`, `npm ci` (doar dacă s-au schimbat dependențele), `prisma generate`, build, reload și
verificare `/login`; dacă build-ul pică sau aplicația nu pornește, revine singur la versiunea anterioară (`deploy/deploy.sh`). Nu ai nevoie de webhook.

```bash
git clone https://github.com/Alecu2026/ProxMox.git && cd ProxMox
cp .env.example .env.local && nano .env.local     # DATABASE_URL, AUTH_SECRET, SEED_USER_*, PROXMOX_SERVERS, PORT=3007
npm ci && npm run build
pm2 start ecosystem.config.js && pm2 save
```

Domeniul și HTTPS: `deploy/nginx.conf.example` (nginx → `127.0.0.1:3007`, `certbot --nginx -d <domeniu>`). Aplicația cere HTTPS (cookie `Secure`), iar nginx trebuie să
trimită `X-Forwarded-For $remote_addr` (limitarea încercărilor de login folosește acest IP).

## Aplicație pe telefon (PWA)

Dashboard-ul se poate instala ca aplicație: pe Android din meniul ⋮ → „Instalează aplicația” (sau din **Meniu → Instalează aplicația** din dashboard), pe iPhone/iPad din Safari → Distribuie →
„Adaugă pe ecranul principal”. Se deschide pe tot ecranul, cu pictogramă proprie (`public/icons/`, sursa: `icon.svg`).

- `app/manifest.ts` — numele, culorile și pictogramele aplicației; `public/sw.js` — service worker (cache doar pentru fișierele statice, pagină „Fără conexiune”, notificări de sistem). **Nu** ține în cache `/api/*`: datele sunt mereu cele de acum.
- Notificările: pe telefon merg doar prin service worker și doar pe **HTTPS**; pe iPhone doar din aplicația instalată (iOS 16.4+). Butonul de notificări arată starea reală (pornit doar dacă browserul permite) și spune ce trebuie făcut când nu merge.
- Notificările apar cât timp aplicația e pornită sau rămâne deschisă în fundal; pentru alerte când telefonul e blocat folosește Telegram / webhook (`TELEGRAM_BOT_TOKEN`, `ALERT_WEBHOOK_URL`).
- Pe ecrane mici antetul are doar sunet, notificări și **Meniu** (cu restul acțiunilor, scris, nu doar iconițe); ținte tactile de minimum 42 px.

## Proxmox Datacenter Manager (toate serverele dintr-un loc)

Dacă ai [Datacenter Manager](https://pdm.proxmox.com/), aplicația citește din el toate serverele adăugate acolo (**doar citire**); fiecare apare separat în dashboard, iar cele noi apar singure.

```
PDM_URL=https://datacenter.exemplu.md
PDM_TOKEN_ID=utilizator@pam!readonly
PDM_TOKEN_SECRET=...
PDM_EXCLUDE=nume-remote          # remote-uri ignorate, de ex. cele conectate deja direct prin PROXMOX_SERVERS
```

- Tokenul are drepturi separate de utilizator: în PDM, **Access Control → Permissions → Add → API Token**, calea `/`, rolul **Auditor**.
- `PDM_USERNAME` / `PDM_PASSWORD` sunt o rezervă pentru cazul în care tokenul nu are drepturi.
- PDM nu expune QEMU guest agent: pentru VM-urile citite așa **nu se vede ocuparea discului din interior** (nodurile și storage-ul da). Pentru partiții, adaugă serverul și direct, în `PROXMOX_SERVERS`.

## Notificări pe telefon (Web Push)

Butonul **Notificări** abonează dispozitivul; serverul trimite alertele și când aplicația e închisă. Cheile VAPID se generează singure (în `pvmon_settings`), dispozitivele sunt în `pvmon_push`.
Se trimit alertele de la `NOTIFY_MIN_LEVEL` în sus (implicit `error`); aceeași problemă nu sună din nou timp de o oră decât dacă se agravează, iar mai multe alerte deodată vin grupate. Pe iPhone, aplicația trebuie adăugată întâi pe ecranul principal.
