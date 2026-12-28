# Foton by Inter Cargo – Ofertare vehicule

Aplicația PWA „Foton by Inter Cargo” (repo `florinx1/fotonagenti`) este folosită de agenții și vânzătorii FOTON/CAVAN ai Inter Cargo Grup (ICG). Fișierul acesta descrie modulul **Ofertare vehicule**. Restul aplicației (raportare discuții dealeri, Stoc DBK, fișe tehnice, catalog Tunland) trebuie să meargă în continuare după orice modificare.

## Cine o folosește
- Agenții și vânzătorii, aproape mereu de pe **telefon**. Nu sunt programatori și nu folosesc Claude.
- Administratori: Florin Loghin (Aftersales & Parts Manager) și Alex (conducerea ICG).
- Tot ce vede utilizatorul, adică interfața, e-mailurile și PDF-ul, este în **limba română**, cu diacritice.

## Structura repo-ului
- `index.html`, `app.js`, `styles.css`: aplicația principală (meniu, raportare discuții dealeri, Stoc DBK, hartă).
- `ofertare.html`: **modulul de ofertare vehicule**, tot într-un singur fișier. Are aprox. 2,6 MB pentru că pozele și siglele sunt incluse ca base64. **Nu citi fișierul întreg.** Caută cu `grep -n` și citește doar zonele de care ai nevoie.
- `catalog.html`: catalogul Tunland (aprox. 3,5 MB, tot cu imagini base64).
- `Code-oferte.gs`: backend-ul Apps Script al ofertelor (arhivă, numerotare, e-mailuri, aprobare preț). Repo-ul are doar o copie; codul activ e în proiectul Apps Script al lui Florin.
- `config.js`: URL-urile `/exec` ale Apps Script și setările.
- `service-worker.js`: cache-ul PWA. **Crește `CACHE_NAME` (ex. `foton-agenti-v41` → `v42`) la fiecare modificare publicată**, altfel telefoanele păstrează versiunea veche. Paginile HTML se încarcă network-first (fără semnal, din cache); restul fișierelor cache-first, iar la instalare se iau cu `cache: 'reload'`.
- `fise-tehnice/`: PDF-urile fișelor tehnice și `fise.json` (lista lor).
- `lib/leaflet`: biblioteca pentru hartă.
- Comutatorul Tekmodi este `const TEKMODI_ON=false;` în `ofertare.html`.

## Stack (nu se schimbă)
- Frontend: HTML/CSS/JS simplu, găzduit pe **GitHub Pages**. Nu se folosesc framework-uri și nu există build step pentru utilizator.
- Backend: **Google Apps Script** legat de Google Sheets. Ofertele au proiectul lor separat (`Code-oferte.gs`), legat de foaia „Oferte”.
- Fișele tehnice sunt găzduite chiar în aplicație, ca PDF-uri, ca să meargă și fără semnal.
- După fiecare publicare, utilizatorii trebuie să închidă complet aplicația și s-o redeschidă.

## Fluxul ofertei (5 pași)
1. Alegi modelul, apoi varianta, din butoane. Datele tehnice din ofertă se schimbă după variantă.
2. Alegi culoarea, opționalele (cu preț scris de mână) și poza de interior. În ofertă apare doar poza aleasă.
3. Completezi prețurile:
   - Rubrici: **preț de listă** (se completează singur), **preț cu discount** și **preț cu suport importator**.
   - Fiecare preț are un câmp fără TVA și unul cu TVA. Completezi unul și celălalt se calculează singur. **TVA este 21%.**
   - Bifa „În ofertă”: prețurile completate se bifează automat. Vânzătorul debifează treptele pe care nu vrea să le vadă clientul. **Prețul final apare mereu.**
   - **Prețul final** e ultimul preț completat: întâi cel cu suport importator, apoi cel cu discount, apoi cel de listă. Pe el se calculează totalul, TVA-ul și avansul.
4. Datele clientului și ale vânzătorului.
5. Oferta se salvează automat în arhivă, cu număr de ofertă, iar conducerea primește un e-mail cu PDF-ul.

## Factura proformă și etapele comenzii
- Flux: ofertată → **proformă emisă** (buton „Emite factură proformă”, din ofertă) → **avans încasat** → alocare serie (administrator) → pe fiecare vehicul: încărcat → PDI → livrat. Factura finală se trece pe fiecare vehicul, oricând după alocare.
- Proforma: seria `ICG-PF`, numerotare continuă de la 000001, dată de Apps Script (`proforma_()` în `Code-oferte.gs`). Se salvează în fila **Proforme**; la reemitere cea veche rămâne „Înlocuită”.
- Tipuri: plată directă (avans % din ofertă), **leasing** (cumpărător = finanțatorul, clientul = utilizator; firmele în fila **Leasing**) și **rezervare** (sumă scrisă de vânzător, fără minim, doar în lei).
- Moneda: directă și leasing în **EUR** (vânzătorul bifează textul de plată: BNR + 0,5%, BNR + 1% sau curs BCR vânzare din data achitării facturii) sau în **lei** (curs BNR luat de Apps Script + adaos ales, ori curs scris de mână).
- **Aprobarea proformei**: proforma emisă de un vânzător primește starea „De aprobat” (coloana `proformaAprobare` în „Oferte”). Vânzătorul nu o poate descărca și nu poate trece avansul până o aprobă Florin sau Alex („Aprobă proforma” / „Respinge proforma” în Etape, `pfAprobare_()`). La aprobare vânzătorul primește PDF-ul pe e-mail; la respingere o reemite. Proformele emise de administratori nu cer aprobare. Alerta de avans neîncasat se numără de la aprobare (`proformaAprobataLa`).
- **Starea vehiculului** pe proformă se alege la emitere: bun nou (fără mențiune), bun nou neînmatriculat, bun nou înmatriculat sau second hand (cu kilometraj obligatoriu). Se scrie în detaliile liniei vehiculului (`PF_STARE`, `pfBuild()`).
- **Proforma de leasing**: vânzătorul alege „Fără serie” (pe proformă scrie „Se comunică după alocare”) sau „Cu serie”. Cu serie și fără serie alocată, butonul devine „Cere alocare serie” (`cerereSerie_()`, oferta trece la „Cerere alocare serie”); administratorul alocă seria, vânzătorul primește e-mail și abia apoi emite proforma, cu VIN-ul pe ea.
- **Alocarea seriei** se poate face din Stoc DBK sau manual (VIN de 17 caractere, cu sursă/notă), din ecranul de alocare. Sursa se salvează în coloana `vinSursa`.
- **Stoc ICG**: `loadDbk()` aduce, din același răspuns `action=stoc`, stocul DBK (`vehicule`) și Stoc ICG (`icg`: unitățile ICG în stoc sau rezervate, completate în aplicația Stoc DBK, repo `florinx1/DBK-STOC`, `apps-script/StocICG.gs`). Aceeași structură de câmpuri; unitățile ICG au în plus `v.icg` (`stoc`/`rezervat`) și `sosire`. Apar în ecranul de alocare și la pasul 2 („Stoc pentru acest model”, vizibil tuturor). Alocarea din Stoc ICG se trimite cu `manual` și nota „Stoc ICG” (nu cere schimbări în Apps Script).
- **Mai multe serii pe o ofertă**: seriile stau în coloana `vinuri` (JSON `{vin,sursa,de,la}`), iar `vin` le are despărțite prin virgulă (afișare, căutare). Numărul de serii de alocat = `unitati` (setat de administrator în ecranul de alocare, „Unități de alocat”) sau, implicit, `cant` de pe proforma curentă (`unitati_()`/`unitOf()`). Cu avans încasat, oferta rămâne la „Avans încasat – de alocat serie” până au serie toate unitățile, apoi trece la „Serie alocată”; vânzătorul primește e-mail doar când sunt alocate toate. Administratorul poate aloca/elibera serii (`aloc_()` cu `scoate`, `unitati`) până la PDI. La o unitate, alocarea unei serii noi o înlocuiește pe cea veche (ca înainte). Manual: câte o căsuță de VIN pentru fiecare unitate fără serie (`renderAllocVins()`).
- **Factura fiscală se încarcă ca PDF**: din butonul din e-mail („Încarcă factura fiscală (PDF din GITS)”), contabilitatea încarcă PDF-ul; pagina (`paginaFactura_()` + `FACT_JS`, pdf.js de pe cdnjs) citește numărul („Numar: ICGP 17237”), data, totalul cumpărătorul/CIF, cantitatea (BUC) și „Intocmit de” din factura GITS și completează câmpurile; dacă factura de avans are mai multe unități decât oferta, `unitati` crește automat; avertizează dacă totalul diferă de suma încasată sau CIF-ul e altul. `confirmaFactura()` salvează PDF-ul în Drive (folderul „Facturi fiscale (GITS)”, link public de vizualizare, `e.fact.pdf`), iar vânzătorul primește factura atașată. Fără PDF se poate confirma doar cu număr și dată (cu confirmare).
- E-mailul către contabilitate (`incMail_()`) are atașat PDF-ul proformei și link de vizualizare (`pfFisier_()` pune fișierul pe „oricine are link-ul”), plus numărul de unități.
- **Modifică proforma** (Etape, cât oferta e la „Proformă emisă”, înainte de încasarea avansului): aceeași proformă, cu același număr și aceeași dată, se rescrie în fila „Proforme” (`proforma_()` cu `modifica`); PDF-ul vechi merge în coș, iar conducerea primește noul PDF. Modificată de vânzător, proforma revine la „De aprobat”. Administratorii o pot modifica și după încasarea avansului, până la livrare (`PF_MOD_ADMIN`); proforma rămâne „Încasată”. „Reemite proforma” rămâne pentru cazul în care e nevoie de număr nou.
- **Avansul proformei** (plată directă) îl alege vânzătorul la emitere: **procent** (implicit cel din ofertă) sau **sumă** cu TVA, în moneda proformei (`avansMod`, `avansVal`; pe proformă, la sumă nu apare procentul).
- **Număr de unități**: proforma se poate emite pentru mai multe bucăți chiar dacă oferta e pentru una (`cant`, 1–50, aplicat vehiculului și opționalelor). La mai multe unități VIN-ul nu apare pe proformă („Se comunică după alocare”), iar leasingul „Cu serie” nu se aplică.
- **Serii scrise manual pe proformă** (ex. cerute de leasing): la orice tip de proformă, „Seria (VIN) pe proformă” are trei opțiuni: Fără serie, Seria alocată (doar la o unitate) și **Scrisă manual** (câte un VIN de 17 caractere pentru fiecare unitate, verificat, fără dubluri). VIN-urile apar în detaliile vehiculului: „Serie șasiu (VIN)” la o unitate, „Serii șasiu (VIN)” + „Serii șasiu (cont.)” câte 8 pe rând la mai multe (limita Apps Script e 160 de caractere pe valoare și 20 de rânduri; `pfBuild()` scurtează datele tehnice ca să încapă). Seriile manuale nu alocă seria în aplicație. La reemitere/modificare se preiau cu `pfViniDin()`.
- **Etape și facturi pe vehicul**: de la alocare, fiecare serie are evidența ei în coloana `vinuri` (JSON, lângă `vin`): `inc`, `pdi`, `liv` (`{data}`), `fact` (`{nr,data,pdf}`). `vehs_()` / `vehsOf()` citesc vehiculele (la comenzile vechi deduc pașii din etapa comenzii); `vehPune_()` scrie și recalculează etapa comenzii (`etapaVeh_()` = vehiculul cel mai în urmă; „Livrată” când sunt livrate toate) și `facturaFinalaNr` (lista numerelor). Livrarea cere avansul încasat, **nu** factura finală. Acțiuni: `vehicul` (trece etapa, unul sau mai multe), `vehInapoi` și `vehFactura` (doar administrator). La o singură unitate rămân butoanele din „Pasul următor”. Etapa „acte” a rămas doar pentru rânduri vechi.
- **Factura finală e individuală pe serie**: contabilitatea încarcă un PDF cu mai multe facturi (câte una pe pagină) sau mai multe PDF-uri; `facturiDin()`/`citeste()` din `FACT_JS` citesc numărul și VIN-ul fiecăreia. La „Restul de plată”, vânzătorul bifează seriile plătite (`vins` în încasare); încasarea se închide când au factură toate (`incGata_()`). Vehicul livrat fără factură finală: e-mail imediat la contabilitate + memento zilnic (`vehDeFacturat_()`, `vehMail_()`), cu link pe comandă (`factLink_()`, `id=final`, semnat cu `sign_`).
- **Raportul numără vehicule**: o ofertă cu mai multe unități se numără cu toate unitățile (`uni()` = maximul dintre `unitOf()` și numărul de serii alocate), iar valoarea e totalul ofertei (pentru o unitate) × unități. Rata de succes rămâne pe oferte. Vehiculele livrate se numără pe serie, după data livrării.
- **Culori pe unități**: la mai multe unități, dacă modelul are mai multe culori, vânzătorul împarte unitățile pe culori (câte bucăți din fiecare; suma trebuie să fie egală cu numărul de unități). Pe proformă apare „Culori exterior: 2 × Alb; 1 × Roșu” în detaliile vehiculului (`pfBuild()`, `pfCuloriDin()` la reemitere/modificare). Nu cere schimbări în Apps Script.
- **Schimbă agent** (Etape, orice utilizator care vede oferta, cât oferta nu e închisă): oferta trece la alt vânzător, cu motiv obligatoriu (`transfer_()`, lista din `agenti_()`). Noul vânzător primește e-mail, cu copie la fostul vânzător și la conducere; în Istoric rămâne „Schimbare agent”, vizibil în Detalii.
- **Încasări → factura fiscală din GITS**: la „Avans încasat” vânzătorul trece doar ce s-a încasat (avans / rezervare / integral), data, suma, moneda, plătitorul și, opțional, copia OP (poză micșorată sau PDF, salvată în Drive, folderul „Dovezi plată (OP)”, link public de vizualizare). Nu mai trece numărul facturii fiscale. „Avans încasat” = `dataIncasare` completată (`avOk`/`avOk_`), nu `facturaAvansNr`. Fiecare încasare stă în coloana `incasari` (JSON, cu `tok` care nu pleacă spre aplicație). E-mailul pleacă la `FACTURARE_CATRE` (adina@intercargo.ro, alex@intercargo.ro), cu copie la Florin, cu link spre OP și butonul „Confirmă factura emisă din GITS” (`doGet?action=factura` → `paginaFactura_()` → `confirmaFactura()`): contabilitatea alege factură de avans/finală, număr și dată; se completează `facturaAvansNr`/`facturaFinalaNr` (dacă sunt goale) și vânzătorul primește e-mail, cu copie la administratori. După avans, cardul „Încasări și facturi fiscale” are „Raportează altă încasare” (rest de plată → factură finală, sau încă un avans; `incasare_()`). O raportare se poate anula cu motiv (`incAnuleaza_()`) doar până e confirmată factura; anularea primului avans readuce oferta la „Proformă emisă”. La anulare contabilitatea primește e-mail „ANULAT – nu emiteți factura”. Memento: `mementoFacturi()` (trigger propriu, zilnic la 9:00, creat de `setup()`; nu rulează sâmbăta și duminica) retrimite e-mailul cu „MEMENTO” în subiect pentru încasările raportate într-o zi anterioară și fără factură confirmată, o dată pe zi (`mem` în încasare), până la confirmare sau anulare.
- Administratorii pot șterge o proformă (buton „Șterge” în cardul „Facturi proforme”); una cu avansul încasat nu se șterge.
- PDF-ul proformei: o pagină, `pfPdf()` în `ofertare.html` (html2canvas + jsPDF). FOTON: sigla FOTON stânga + Inter Cargo dreapta. CAVAN: doar CAVAN + Inter Cargo, fără FOTON. Datele ICG (sediu, conturi) sunt în `ICGF`.
- Avans neîncasat după 3 zile lucrătoare: e-mail la vânzător și apare în Raport → „Proforme neîncasate”. Vânzătorul alege: avans încasat, mai are nevoie de timp (alerta revine peste 3 zile), a renunțat, nu mai răspunde.

## Clienți salvați (fila „Clienti”)
- La fiecare ofertă salvată (`save_()` → `clientUpsert_()`), datele clientului se salvează/actualizează în fila **Clienti**: tip (PJ/PF), nume, CUI, Reg. Com., adresă, persoană de contact, telefon, e-mail. Cheia: CUI la firme, altfel nume + telefon. Câmpurile goale nu șterg ce era salvat. La prima rulare agenda se completează din ofertele existente (`clientiTab_()`).
- Pasul 3: câmpul „Client ofertat înainte? Caută-l și preia datele” caută după nume, CUI sau telefon (`cliLoad()`, `cliFill()`). Vânzătorul vede doar clienții ofertați de el (coloana `useri`); administratorii pe toți. Când se scrie un CUI și numele e gol, întâi se caută în clienții salvați (inclusiv ai altor vânzători, doar după CUI exact, `clientCui_()`), apoi în ANAF. Avertismentul „Clientul a mai primit ofertă de la alt vânzător” rămâne.

## Preț minim și aprobare
- Prețul de listă, discountul maxim și prețul minim pentru fiecare model se citesc din fila **Preturi** a Google Sheet-ului (coloanele `pretLista`, `discountMaximPct`, `pretMinim`). **Nu scrie prețuri în cod.**
- Dacă vânzătorul pune un preț sub minim, oferta primește starea „Așteaptă aprobare preț” și Florin și Alex primesc e-mail. Până la aprobare, vânzătorul nu poate descărca PDF-ul și nu poate printa.
- Administratorii pot da orice preț fără aprobare.
- Pentru „Preț respins” se cere un motiv. Vânzătorul modifică prețul din Arhivă și salvează din nou.

## PDF-ul ofertei
- Ofertele au **2 pagini**; eToano are 3, pentru că are în plus pagina cu spațiul de încărcare. Nu adăuga pagini noi fără acordul lui Florin.
- PDF-ul trimis pe e-mail și cel descărcat se fac cu **html2canvas + jsPDF** (`offerPdf()` în `ofertare.html`), nu cu printul din browser. html2canvas nu știe `object-fit`; de asta se ocupă `fitImgs()`, care redesenează pozele la mărimea căsuței. Testează mereu PDF-ul din `offerPdf()`, nu doar printul.
- Ofertele CAVAN au sigla și filigranul CAVAN. Celelalte au sigla FOTON și pe cea Inter Cargo.
- Se generează pe telefon, inclusiv pe iPhone. Ai grijă la dimensiunea imaginilor, pentru că pe iPhone generarea a mai picat din cauza lor.
- Antet ICG: INTER CARGO GRUP S.R.L., CIF RO18039372, Șos. de Centură nr. 5-7, Bragadiru, Ilfov.

## Funcții oprite temporar
- **Accesoriile Tekmodi** sunt oprite dintr-un singur comutator. Catalogul și regulile de montaj au rămas în cod. Nu le șterge și nu le porni fără confirmarea lui Florin.

## Cum lucrezi
- Fă modificări mici și țintite. Nu rescrie fișiere întregi fără motiv.
- Înainte de commit, testează în Chrome headless (Playwright), la dimensiune de telefon. Parcurge o ofertă completă pentru cel puțin un model FOTON și unul CAVAN, generează PDF-ul cu `offerPdf()` și verifică numărul de pagini și pozele.
- Nu pune în repo parole, chei sau date de clienți.
- Mesajele de commit se scriu în română, scurt.
- La final explică-i lui Florin, pe scurt și în română, ce s-a schimbat și ce trebuie să facă el: redeploy la Apps Script, coloane noi în Sheet sau altceva.
- Dacă o modificare cere schimbări în `Code-oferte.gs`, spune clar că Florin trebuie să facă o **nouă implementare** (Deploy → Manage deployments → versiune nouă) în Apps Script.

## Piața vehiculelor comerciale (DGPCI)
- `piata.html`: pagina „Piața Auto România – analiză” (tile pe ecranul principal). Citește `data/dgpci.json` (sau `APP_CONFIG.DGPCI_URL`, dacă e setat).
- `data/dgpci.json` este generat automat de GitHub Actions (`.github/workflows/dgpci-lunar.yml`, zilnic în zilele 1–10) cu scripturile din `dgpci/` (`monthly.py` → `parse.py`, `acea.py`, `build_data.py`, `build_xlsx.py`). Istoricul e în `dgpci/db/rec_YYYYMM.parquet`. Nu edita JSON-ul de mână.
- DGPCI blochează descărcarea de pe serverele GitHub (HTTP 403). Nu ocoli blocajul. Florin urcă arhiva lunii (sau Excelurile ei) în `dgpci/incarcare/`; workflow-ul pornește singur la push, verifică fișierele și ACEA, publică și șterge arhiva. Din ziua 3, rularea programată eșuează (e-mail de reamintire) dacă lipsește luna trecută. Publicarea se oprește dacă din aplicație ar dispărea luni care nu sunt în `dgpci/db`.
- Arhivele originale, Excelul complet și baza Google Sheets ajung în Google Drive-ul lui Florin prin Apps Script (secretele GitHub `GAS_URL`, `GAS_TOKEN`). Codul Apps Script nu e în repo (conține parola).
- Conține vehicule noi plus vehicule înscrise ca uzate, dar cu prima înmatriculare în același an (filtrul „Tip înmatriculare”), din categoriile N1/N2/N3, M2/M3, speciale și remorci. Fără autoturisme M1.
- **Briefingul comercial FOTON NU apare în aplicație.** Se trimite doar pe e-mail lui Florin și lui Alex.
- Dimensiuni: segment, categorie comunitară (inclusiv N1G/N2G/N3G), suprastructură DGPCI, finanțare (Leasing = „proprietar, netitular CI”; Achiziție directă = „proprietar și titular CI”), combustibil, județ.
- Service worker-ul încarcă `data/*.json` network-first, ca luna nouă să apară imediat.

## Piețe europene
- `europa.html`: pagina „Piețe europene – analiză” (tile pe ecranul principal), câte o filă pe țară (`?t=es`). Fiecare țară e o analiză separată; comparația cu România apare doar la butonul „Compară cu România” (citește `data/dgpci.json`).
- Spania: `data/eu_es.json`, generat de `.github/workflows/europa-lunar.yml` (zilnic) cu `europa/es/es_monthly.py` (descarcă microdatele DGT, format fix 714 caractere) și `europa/build_eu.py es`. Istoric în `europa/es/db/rec_YYYYMM.parquet`. Nu edita JSON-ul de mână.
- La vehiculele finalizate de carosieri se ia marca șasiului (`MARCA_VEHICULO_BASE`). Finanțarea e indicativul de renting din DGT. Regiunea = provincia vehiculului.
- Ungaria: `data/eu_hu.json` din KSH (STADAT 24.2.1.20, trimestrial, doar totaluri pe tip, fără mărci), `europa/hu/hu_update.py`.
- Bulgaria și „Europa pe țări”: `data/eu_acea.json` din comunicatele trimestriale ACEA (PDF, cumulat de la începutul anului), `europa/acea/acea_update.py`; numele fișierelor ACEA sunt neuniforme (lista `KNOWN`). Portalul bulgar data.egov.bg și statistica sârbă blochează accesul automat (și din România): nu ocoli blocajul. Serbia nu e în ACEA.
- Workflow `europa-hu.yml` (săptămânal): Ungaria + ACEA. Polonia (`europa/pl`, CEPiK API) și Cehia (`europa/cz`, extrasul RSV) rulează în `europa-lunar.yml`; istoricul Poloniei în `europa-pl-backfill.yml`.
- Grecia: fila `?t=gr` folosește tot `data/eu_acea.json` (preselectează Grecia).
- Serbia: `data/eu_rs.json` din `europa/rs/rs_data.py`, cu cifrele introduse manual din comunicatele trimestriale RZS (site-ul RZS blochează GitHub). La fiecare comunicat nou (aprox. martie, iunie, septembrie, decembrie) se adaugă trimestrul în `Q` și se rulează scriptul.
- Polonia activată (dec. 2026): istoric CEPiK ian. 2023 – nov. 2026 verificat față de PZPM 2025 (camioane noi >3,5 t: CEPiK 27.828 vs PZPM 29.979, același top 5 mărci). Marca lipsă din CEPiK se deduce din model în `build_eu.py`. PZPM (www1.pzpm.org.pl, fișier lunar PZPM_SCiBUS_MM_YYYY.xlsx) e sursa de referință pentru verificare; nu e încă integrat automat.
- Țări încă neactivate în `DISPON` (`europa.html`): Cehia (extrasul RSV pare să nu mai conțină înmatriculările din aprilie 2025 încoace – de verificat), Germania.

## Versiunea în engleză, cu parolă (`market/`)
- `market/index.html`: „Market Intelligence” (Romanian Commercial Vehicle Market), aceeași analiză ca `piata.html`, în engleză, pentru parteneri externi (ex. FOTON China). Nu are legătură spre restul aplicației și nu apare în meniu. Link: `https://florinx1.github.io/fotonagenti/market/`.
- Datele sunt criptate în `market/data.bin` (ECDH P-256 + AES-GCM), generat de `market/build_en.py` din `data/dgpci.json` (traduce etichetele; pasul rulează în `dgpci-lunar.yml`). Nu necesită secrete în GitHub.
- Utilizatorii sunt în `market/keys.json` (doar hash-ul numelui + cheia împachetată cu parola). Adăugare: `python market/users.py add florin <utilizator_nou>` (cere parola lui `florin`). Ștergere: `python market/users.py remove <utilizator>`. Parolele nu se pun niciodată în repo.
- Dacă modifici `piata.html`, fă aceeași modificare și în `market/index.html`. Etichetele noi din DGPCI se traduc în dicționarele din `build_en.py`.
- Google (Apps Script, Drive) e blocat în China, de aceea pagina nu folosește Google.

## Formular feedback training (`feedback/`)
- `feedback/index.html`: formular de feedback pentru cursurile FOTON (Germania, Polonia etc.), de sine stătător; are buton în meniu, la „Numai pentru Aftersales” (`index.html`). Link: `https://florinx1.github.io/fotonagenti/feedback/`.
- Colegul completează în română și apasă **Trimite răspunsurile**: răspunsul ajunge în Google Sheet-ul „Feedback training ICG” (fila „Răspunsuri”, un rând per răspuns, după `ID`; retrimiterea actualizează același rând), iar Florin primește e-mail. Fila „Pe cursuri” face mediile cu QUERY.
- Backend: `feedback/Code-feedback.gs` (copie; codul activ e în proiectul Apps Script al lui Florin). URL-ul `/exec` se pune în `FEEDBACK_API` din `feedback/index.html`; cât e gol, „Trimite” cere salvarea ca fișier. Sheet-ul și cheia de administrator se creează cu `setup()` (cheia stă în Script Properties și se trimite pe e-mail; nu se pune în repo).
- Fila **3. Arhivă** apare doar cu cheia de administrator (prima dată `feedback/?admin`, apoi cheia rămâne în browser): medii pe cursuri, lista răspunsurilor, „Deschide” → versiunea EN. Traducerile EN se salvează în Sheet (coloana „Traduceri EN (JSON)”) la traducere și la PDF.
- Rămân și exportul/importul ca fișier `.json`. Scor pe secțiuni și scor general (media mediilor, N/A exclus). Traducere automată MyMemory, editabilă.
- Stil: business plan-ul FOTON HDT (Arial, numere de secțiune 01–09, tabele cu antet #558ED5), sigla FOTON neagră. Logourile (Inter Cargo, FOTON, FOTON Total Care, Easy Move) sunt base64 în fișier. Subsolul cu logouri apare pe fiecare pagină la tipărire.
