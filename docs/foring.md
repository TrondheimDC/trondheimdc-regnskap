# Føring

Slik føres en måned fra Checkin i Fiken. Oppsett og kjøring står i [README](../README.md).

Fører Checkin-regnskapsbilaget i Fiken. Per måned blir det:

- ett *salg* (billettinntekter): ekstern faktura på Checkin AS, betalt til Checkin-kontoen samme dag,
- ett *kjøp* (Checkin-gebyrer),
- én *fri postering* per utbetaling fra Checkin til banken.

Bilaget legges ved alle føringene. Før noe føres, kontrolleres alle tallene mot rapporten selv og mot Checkin-kontoen i Fiken.

Det gjøres i web-appen på https://regnskap.trondheimdc.no, som fungerer på mobil. Logg inn med Fiken og velg bilaget fra innboksen. Gjennomgangen viser tallene og kontrollene, og hvert tall er markert i PDF-en. Avslutt med «Lag utkast» eller «Bokfør».

Logikken ligger i `src/lib` (PDF-leser, oppskrift, kontroller, Fiken-klient).

## Arkitektur

- **Statisk SPA:** Next.js `output: "export"`, servert av nginx. Ingen app-server, database eller hemmeligheter på serveren.
- **Innlogging:** OAuth med PKCE direkte mot Fiken. Tokenet ligger bare i nettleserfanen (sessionStorage). Hvem som har tilgang styres i Fiken: godkjente brukere på Fiken-appen og tilgang til selskapet.
- **Fiken-API:** api.fiken.no støtter ikke CORS, så nginx videresender `/api/fiken/*` til API-et. Proxyen har ingen nøkler. Hver forespørsel bruker den innloggede brukerens eget token.
- **Oppskriften:** ligger i `regnskap.config.json` og bygges inn i appen. En endring krever commit og deploy.

Se [deploy.md](deploy.md) for oppsett av Fiken-app, GitHub, nginx og DNS.

## Utvikling

```sh
mise install                       # Node + pnpm
cp .env.example .env.local         # NEXT_PUBLIC_FIKEN_CLIENT_ID=...
pnpm install
pnpm dev                           # http://localhost:3000
pnpm dev:mock                      # mot en falsk Fiken i nettleseren, uten innlogging
mise run check                     # lint, typecheck, test
```

Testene i `test/` bruker en generert PDF (`test/pdf-fixture.ts`) og en falsk Fiken-klient (`test/booking.test.ts`). Ekte bilag skal ikke sjekkes inn.

Verktøyet er skrevet i TypeScript og bruker [zod](https://zod.dev) til validering og [unpdf](https://github.com/unjs/unpdf) (pdf.js) til å lese PDF-en. PDF-en leses i nettleseren.

## Flyten

Checkin sender regnskapsbilaget som PDF til Fiken-innboksen. Verktøyet henter PDF-en derfra, leser tallene og fører dem. Det går gjennom de samme stegene hver gang:

1. **Leser** netto endring per Checkin-konto fra sammendragssiden (side 2) i PDF-en og viser hvilken linje i oppskriften hvert beløp havner på.
2. **Kontrollerer** tallene mot resten av rapporten:
   - Beregnet mva mot Checkins mva-kontoer (2701/2711).
   - Utbetalingsoversikten mot 1920.
   - Salg minus kjøp mot netto endring på 1500 + 1920 + 1921.
   - At bilaget bare nevner ett år av arrangementet (`event`, f.eks. «TDC 2026»), se [Begrensninger](#begrensninger).
   - Nye balansekontoer i bilaget gir en merknad, se [Kontoplanen](#kontoplanen).

   Verktøyet fører ikke på mva-kontoene selv. Fiken fører mva ut fra mva-typen på linjen, som i den manuelle oppskriften. 2701/2711 er Checkins kontoer i PDF-en.

   Netto og mva på en linje kan avvike noen øre fra bilaget, mens summen inkl. mva er lik. Se [Øreavrunding](#øreavrunding).
3. **Sjekker mot Fiken:**
   - at bankkontoene finnes,
   - at vedlegget finnes,
   - om salg, kjøp eller utkast for måneden allerede er ført,
   - hvilke utbetalinger som allerede er flyttet til banken i Fiken (se [Utbetalinger](#utbetalinger-fri-posteringer)).

   Deretter **avstemmes Checkin-kontoen** i Fiken (`checkinAccount`, f.eks. 1960:10001) mot rapporten, se under.
4. **Spør** før noe skrives. I web-appen bekrefter du i en dialog. Hvis noen kontroller feilet, må du først krysse av for at du har sett avvikene.
5. **Fører** salget og kjøpet, og én fri postering per utbetaling som ikke allerede finnes. PDF-en legges ved alt, og linjene periodiseres hvis det er konfigurert.

Gjennomgangen skriver ingenting. Etter den er det to valg:

- **«Lag utkast»**: lager salgs- og kjøpsutkast i Fiken med vedlegg.
  - Fiken har ingen utkast for fri postering. Utbetalingene føres derfor som *åpne* fri posteringer, som kan slettes uten motpostering.
  - Hvis periodisering er konfigurert, må den gjøres manuelt når utkastet bokføres, fordi utkast ikke kan periodiseres via API-et.
- **«Bokfør»**: fører alt ferdig.

Bilaget velges fra innboksen på forsiden. Et bilag som ligger lokalt, åpnes under «Ad hoc».

Med Checkin som kunde og leverandør får salget og kjøpet ikke noe fakturanummer: Fiken viser referansen som Checkins fakturanummer, og Checkin sender ingen faktura. Uten kontakt får de referansen `Checkin YYYY-MM`. Verktøyet nekter å føre samme måned to ganger: en måned er ført når det finnes et salg eller kjøp i måneden betalt til eller fra Checkin-kontoen, og et utkast kjennes igjen på dato og beløp.

### Føre deler av måneden

Salg, kjøp og utbetalinger kan føres hver for seg. Fjern haken under «Dette føres» for det du vil føre senere.

Det som allerede ligger i Fiken, bokført eller som utkast, hoppes over og kan ikke velges. Slik retter du et feil bilag: annuller det i Fiken, åpne bilaget igjen og før bare det som mangler. Kontrollene regner med hele måneden, også det som føres senere.

## Kontrollere en ført måned

Et bilag der alt allerede er ført kan åpnes igjen, også når salget eller kjøpet er ført for hånd. Da vises en kontroll i stedet for knappene for å føre, og ingenting skrives til Fiken. Mangler noe, vises gjennomgangen med bare det som mangler valgt.

Kontrollen finner månedens salg og kjøp i Fiken. Det er dem med referansen `Checkin YYYY-MM`, og alt som er datert i måneden og betalt til eller fra Checkin-kontoen, så også måneder som er ført for hånd kommer med. Deretter sjekkes:

- **Linjene:** netto og mva per konto og mva-type i Fiken mot bilaget. Mangler, dobbeltføringer og feil konto eller mva gir avvik. Mva kan avvike med inntil 1 kr på grunn av avrunding.
- **Utbetalingene:** hver utbetaling i bilaget skal være flyttet til banken, på samme måte som under [Utbetalinger](#utbetalinger-fri-posteringer).
- **Checkin-kontoen:** det som er flyttet ut i måneden, utenom salget og kjøpet, mot det Checkin har utbetalt, og saldoen ved månedsslutt mot det Checkin holder for oss. Et saldoavvik kan stamme fra en tidligere måned.

En måned som er ført med mva regnet av Fiken, er noen øre feil. Den kan rettes herfra, se [Rette eldre måneder](#rette-eldre-måneder).

## Utbetalinger (fri posteringer)

Hver rad i *Utbetalingsoversikt* i bilaget blir én fri postering:

| | |
|---|---|
| Debet | `bankAccount` (1920:10001) |
| Kredit | `checkinAccount` (1960:10001) |
| Dato | Checkins «Bokført»-dato for utbetalingen |
| Tekst | `MM.YYYY Innbetaling fra Checkin (bilag 17342:13)` |

Fiken legger selv til «Fri postering registrert via API: » foran teksten.

**Allerede ført.** En utbetaling hoppes over hvis den allerede er flyttet til banken i Fiken. Det gjelder i to tilfeller:

- en postering har bilagsnummeret i teksten, fordi den er ført av verktøyet før;
- en postering på Checkin-kontoen har samme beløp og er datert fra 3 dager før til 10 dager etter «Bokført»-datoen, f.eks. en superføring fra banklinjen.

Hver postering brukes bare én gang, så to like utbetalinger kobles ikke til samme postering. Annullerte posteringer telles ikke.

**Bankavstemming.** Utbetalingene skal ikke lenger superføres for hånd. Banklinjen på 1920 må fortsatt avstemmes i Fiken, men kobles nå til posteringen som allerede finnes:

- Velg *Legg til som bilag* hvis Fiken foreslår det.
- Ellers velg *Alternativer → Finn eksisterende posteringslinje*.
- Ikke velg *Registrer ny fri postering*. Da blir utbetalingen ført to ganger.

Fiken-API-et har ikke tilgang til banklinjer, så koblingen kan ikke gjøres av verktøyet. Om Fiken foreslår koblingen selv når datoene avviker med noen dager, er ikke avklart. Se [TODO.md](TODO.md).

## Oppskriften

`sale` og `purchase` i konfigurasjonen er den manuelle oppskriften:

| Fiken | Konto | Mva | Beløp fra Checkin-konto |
|---|---|---|---|
| Salg "TDC 2026" | 3000 | 25 % | 3000 |
| Kjøp "Checkin gebyr" | 4300 | 25 % | 4300 |
| Kjøp "Transaksjonsgebyr" | 4300 | ingen | 4335 |

Alle linjer føres på vår egen konto (`sale.account` / `purchase.account`), uansett hvilken konto Checkin har brukt.

Checkin-kontonumrene i `from` brukes bare til å finne riktig beløp i rapporten. Flere Checkin-kontoer kan slås sammen på én linje, f.eks. `"from": ["4300", "4302", "4303"]`.

Resultatkontoer (3000–8999) i rapporten som ikke er dekket av oppskriften stopper kjøringen. De må enten legges til i en `from` eller i `ignore`. Feilmeldingen forklarer kontoen hvis den er i Checkins kontoplan.

### Checkin som kunde og leverandør (reskontro)

Hvis Checkin er satt som kunde på salget og leverandør på kjøpet, havner føringene i Checkins reskontro i Fiken: kundereskontro 1500:XXXXX og leverandørreskontro 2400:XXXXX. Kontakten angis med kontakt-ID eller org.nr.:

```json
"sale":     { "account": "3000", "customer": { "organizationNumber": "994035053" }, "lines": [ … ] },
"purchase": { "account": "4300", "supplier": { "contactId": 1234567 },            "lines": [ … ] }
```

- **Salg:** med kunde føres det som *ekstern faktura* på kunden, betalt til Checkin-kontoen samme dag, slik regnskapsfører har ført det. Uten kunde blir det et *kontantsalg*.
- **Kjøp:** med leverandør blir det et leverandørkjøp (`kind: "supplier"`), betalt med en gang fra Checkin-kontoen.
- **Finne riktig kontakt:** søk opp Checkin under *Kontakter* i Fiken. Kontakt-ID-en står i adressen til kontakten. Checkin AS har org.nr. 994 035 053. Noen gebyrer kommer fra CheckinPay AS (se side 3 i bilaget).
- **Kontroll:** verktøyet sjekker at kontakten finnes og har riktig rolle, og stopper hvis ikke.

## Checkins rapporter og kontoplan

Kilde: [Regnskap i Checkin fra A til Å](https://www.checkinevent.com/helpcenter/regnskap-i-checkin-101-0).

### Rapportene

Checkin sender to rapporter. Bare regnskapsbilaget skal føres.

- **Oppgjørsrapport:** kvittering for hvert oppgjør, som utbetales hver 14. dag. Den viser hva oppgjøret består av, et sammendrag per arrangement og en transaksjonsliste omtrent som et kontoutdrag. Den føres ikke, men kan brukes til å kontrollere en utbetaling.
- **Regnskapsbilag:** alle bevegelser i måneden.
  - **Side 2:** balanse (IB, netto endring, UB), resultat og utbetalingsoversikt. Verktøyet leser denne siden.
  - **Side 3:** «Regnskapstall for motregning», som Checkin anbefaler å føre. Den viser de samme beløpene fordelt på mva, avdeling, prosjekt og leverandør, f.eks. Checkin AS og CheckinPay AS. Vi trenger ikke den fordelingen så lenge bare ett arrangement selger billetter om gangen, se [Begrensninger](#begrensninger).
  - **Excel-filen:** har alle posteringene.

### Kontoplanen

Kontonumrene i bilaget er Checkins standard kontoplan. Vi bruker dem bare for å finne beløpene. I Fiken føres de på våre egne kontoer, fordi Fiken fungerer annerledes:

- **Mva:** Fiken fører mva selv ut fra mva-typen på linjen. Vi fører aldri direkte på 27xx.
- **Pengene hos Checkin:** de ligger på en betalingstjenestekonto (1960:xxxxx), ikke på en bankkonto.
- **Periodisering:** Fiken periodiserer selv.

| Checkin | Betyr | I Fiken |
|---|---|---|
| 3000 Salgsinntekt, mva-pliktig | Billetter med 25 % mva | Salg på 3000, høy sats |
| 4300 Varekostnad inkl. mva | Gebyrer til Checkin med mva | Kjøp på 4300, høy sats |
| 4335 Varekostnad uten mva | Gebyrer uten mva, f.eks. transaksjonsgebyr | Kjøp på 4300, uten mva |
| 2701 / 2711 Utgående / inngående mva, høy sats | Mva på billetter / gebyrer | Føres av Fiken. Brukes i mva-kontrollen |
| 1920 Bankinnskudd | Det som er utbetalt til banken i perioden | Fri postering 1960:10001 → 1920:10001. Brukes i utbetalingskontrollen |
| 1921 Bankinnskudd Checkin | Saldoen vår hos Checkin | `checkinAccount` (1960:10001). Brukes i saldokontrollen |
| 1500 Kundefordringer | Fakturerte billetter som ikke er betalt | Ligger på `checkinAccount`. Brukes i saldokontrollen |
| 3990 / 2965 Periodisert salgsinntekt / forskuddsbetalt inntekt | Checkins periodisering frem til arrangementet | Begge står i `ignore`. Se [Periodisering](#periodisering) |

Nye kontoer flagges før noe føres:

- **Resultatkontoer** (f.eks. 3200, 7745) stopper kjøringen, se [Oppskriften](#oppskriften).
- **Balansekontoer** (f.eks. 2900, 1922) gir en merknad i kontrollene, med Checkins forklaring av kontoen. En balansekonto er ny hvis den ikke står i `reconcile` eller `ignore`. Merknaden stopper ikke føringen, men kontrollen av salg minus kjøp vil som regel også avvike.

Disse har vi ikke sett ennå, men de finnes i Checkins kontoplan:

- **3200** salg unntatt mva og **2704** utgående mva, lav sats (f.eks. mat): trenger en egen salgslinje med riktig mva-type.
- **2900** gjeld til kunde (deltaker har betalt for mye): trenger egen vurdering.
- **1922** direktebetaling: betalt direkte til oss, ikke via Checkin. Pengene har aldri vært hos Checkin.
- **7745** øreavrunding (under 50 øre per bestilling), **7770** internasjonalt overføringsgebyr, **7800 / 7835** tap på fordringer: trenger en egen linje på riktig konto i Fiken.

Spør regnskapsfører før noen av disse legges i oppskriften.

**Checkins 7745 og vår 7740** er samme slags konto: øreavrunding uten mva. Forskjellen er hvor avviket oppstår.

- **7745 hos Checkin:** en deltaker har betalt noen øre for mye eller for lite på en bestilling. Det er en ekte bevegelse i bilaget, og den endrer det Checkin holder for oss.
- **7740 hos oss** (`reconcile.roundingAccount`): retter øreavvik mellom Fikens mva og Checkins mva på eldre måneder (se [Øreavrunding](#øreavrunding)). Den finnes bare i Fiken, ikke i bilaget.

Hvis 7745 dukker opp, må det tenkes gjennom før det føres:

- **Oppskriften kan ikke føre det riktig i dag.** Alle linjer føres på `sale.account` eller `purchase.account`. Legges 7745 i en `from`, havner avrundingen på 3000 eller 4300, ikke på 7740.
- **`ignore` er feil.** Beløpet mangler da i Fiken, og saldokontrollen avviker med de ørene.
- **Det må ikke føres mellom Checkin-kontoen og 7740.** Kontrollen for eldre måneder regner alle slike posteringer i måneden som vår mva-avrunding. En ført 7745 ville da skjule, eller lage, et mva-avvik. Bruk en egen konto, eller lær kontrollen å skille dem.

Om gebyrene: transaksjonsgebyret er en prosent per billett. Systemavgiften er en prosent pluss et fast beløp per billett. Tilbakebetalingsgebyret er 10 kr inkl. mva per refusjon. Andre gebyrer er SMS, print, EHF, etikettutskrift og gratisbilletter.

## Øreavrunding

Netto og mva i Fiken kan avvike noen øre fra Checkins bilag. Summen inkl. mva er alltid den samme, og det er den som går inn og ut av Checkin-kontoen.

**Hvorfor.** Checkin regner mva på hver billett og hvert gebyr, runder hver til hele øre og summerer. Summen av mva blir da ikke nøyaktig 25 % av summen av netto. Fiken regner mva av linjen selv og godtar ikke et annet beløp: netto må være brutto / 1,25 (eller tilsvarende sats). Det finnes ingen kombinasjon som gir både Checkins netto og Checkins mva på én linje.

**Hva vi gjør.** Vi fører bruttobeløpet Checkin faktisk har belastet (Checkins netto + Checkins mva) og lar Fiken regne netto og mva av det. Eksempel:

| | Netto | Mva | Sum inkl. mva |
|---|---:|---:|---:|
| Checkin (bilaget) | 1 234,40 | 308,65 | 1 543,05 |
| Fiken | 1 234,44 | 308,61 | 1 543,05 |

Alternativet, å føre Checkins netto og la Fiken regne 25 %, gir riktig netto men feil sum, og da stemmer ikke Checkin-kontoen mot bilaget.

**Hvor det vises.**
- Gjennomgangen viser en kort «Øreavrunding»-linje: vår mva mot Checkins.
- I Fiken får linjen teksten `Checkin gebyr (øreavrunding, mva hos Checkin 308,65 kr)`, så bilaget selv forklarer avviket mot vedlegget.

**Grenser.** Det gjøres bare når avviket er under 1 kr og det er én linje med den mva-typen. Større avvik blir stående og fanges av kontrollene. Mva-kontrollen feiler hvis avrundingen havner i Skatteetatens disfavør: mindre utgående mva enn billettene viser, eller mer inngående mva enn Checkin fakturerte. Det er noen øre; vurder om du vil føre likevel.

Slå av med `"reconcile": { "useCheckinVat": false }`. Da føres Checkins netto med 25 % mva, og Checkin-kontoen vil avvike med noen øre.

### Rette eldre måneder

Måneder som er ført før dette, med Checkins netto og mva regnet av Fiken, har samme avvik: summen inkl. mva er noen øre feil, og Checkin-kontoen avviker like mye. Kontrollen av en ført måned finner det og foreslår en *fri postering* som retter det:

| | |
|---|---|
| Debet / kredit | `checkinAccount` (1960:10001) ↔ `reconcile.roundingAccount` (standard 7740 Øreavrunding), uten mva |
| Beløp | Salg − kjøp inkl. mva i Fiken mot det samme i bilaget, for den måneden |
| Dato | Siste dag i måneden |
| Tekst | `Øreavrunding Checkin 2026-03: ført med mva regnet av Fiken, …` med begge summene |

Åpne den førte måneden i web-appen. Kortet «Øreavrunding» viser posteringen. Trykk «Før øreavrunding» og bekreft.

Mva rettes ikke. Mva-meldingene for de terminene er sendt, og avviket er noen øre per måned. Hver måned rettes for seg, så rekkefølgen spiller ingen rolle. Når en måned er rettet, foreslås det ikke igjen, fordi kontrollen regner med alle posteringer mellom Checkin-kontoen og avrundingskontoen i måneden, også de som er ført for hånd. Forslaget gis bare når avviket er under 1 kr og både salget og kjøpet er funnet. Større avvik er en feil linje, ikke avrunding.

Er perioden låst i Fiken, avviser Fiken posteringen. Da må den føres for hånd i en åpen periode. Verktøyet finner bare øreavrundinger datert i måneden, så det vil fortsatt foreslå en for den måneden. Ikke før den på nytt.

## Avstemming av Checkin-kontoen

Kontoen "Utenlandsk bankkonto / betalingstjeneste Checkin" i Fiken speiler pengene Checkin holder for oss:

- Salget fører inn på kontoen.
- Kjøpet (gebyrene) trekker fra kontoen.
- Hver utbetaling flyttes ut av kontoen med en fri postering til bankkontoen.

Før noe føres, henter verktøyet saldoen på kontoen fra Fiken ved slutten av forrige måned og ved slutten av rapportmåneden. Kontrollene regner med det kjøringen selv vil føre, altså de fri posteringene som ikke finnes fra før. Saldoen sammenlignes med rapporten på to måter:

1. **Utbetalinger.** Det som flyttes ut av kontoen i løpet av måneden skal være nøyaktig lik det Checkin sier er utbetalt til banken. Det som flyttes ut er det som allerede er ført i Fiken pluss de nye fri posteringene. Det Checkin har utbetalt er nettobevegelsen på `reconcile.payoutAccounts` (1920 «Bankinnskudd»).
   Et avvik betyr som regel at noe annet er ført på Checkin-kontoen. Det kan også bety at en utbetaling allerede er ført med feil beløp, eller datert i neste måned.
2. **Saldo (valgfritt).** Hvis `reconcile.balanceAccounts` er satt, sammenlignes saldoen på kontoen etter føring med utgående saldo på de kontoene i Checkin-rapporten, altså det Checkin holder for oss. Saldoen etter føring er saldoen i Fiken pluss salget, minus kjøpet og de nye utbetalingene.

Etter «Bokfør» hentes saldoen på nytt for å bekrefte at Fiken har ført det som var planlagt.

```json
"reconcile": { "payoutAccounts": ["1920"], "balanceAccounts": ["1500", "1921"], "outputVat": { "HIGH": "2701" }, "inputVat": { "HIGH": "2711" } }
```

I Checkins regnskapsbilag er 1500 kundefordringer (fakturerte billetter som ikke er betalt ennå) og 1921 penger Checkin/CheckinPay holder for oss. 3990 og 2965 er Checkins egen periodisering, som vi ikke følger, og står derfor i `ignore`. Se [Checkins rapporter og kontoplan](#checkins-rapporter-og-kontoplan).

## Begrensninger

- **Ett arrangement om gangen:** Verktøyet leser totalene på side 2, ikke per arrangement på side 3. Alt salg i måneden føres derfor som ett salg, f.eks. «TDC 2026». Det stemmer så lenge bare ett arrangement selger billetter om gangen. Starter billettsalget for neste år før årets konferanse er holdt, blandes f.eks. 2026 og 2027 sammen i samme føring og i samme periodisering.
  For å støtte det må verktøyet lese hvert arrangement for seg fra side 3 og føre ett salg og ett kjøp per arrangement, hver med sin egen periodisering. Flere føringer er ikke noe problem når det skjer automatisk.
  Inntil da: ikke start salget for neste år så lenge det fortsatt er bevegelser på årets arrangement, som salg, refusjoner eller gebyrer.
  Kontrollen «Bare ett TDC-arrangement i bilaget» feiler hvis bilaget nevner mer enn ett år, f.eks. TDC 2026 og TDC 2027. Andre arrangementer, som partnerstanden, er greit så lenge de ikke har et annet år i navnet. Navnet står i `event` i konfigurasjonen. Finner kontrollen ikke navnet i det hele tatt, gir den en merknad.
- **PDF-leseren:** Den er testet mot et ekte regnskapsbilag (september 2026). Den finner sammendragssiden med *Resultat*, rader som starter med `<konto> - <navn>` og beløpet under *Netto endring*. Hvis Checkin endrer oppsettet, vil kontrollene i steg 2 feile.
- **Banklinjer:** Fiken-API-et har ingen banklinjer eller avstemming. Den fri posteringen må derfor kobles til banklinjen i Superføring for hånd, se [Utbetalinger](#utbetalinger-fri-posteringer).
- **Dato:** Fiken anbefaler å datere overføringer fra betalingstjenester med datoen pengene kom inn på banken. Verktøyet bruker Checkins «Bokført»-dato. Hvis en utbetaling krysser et månedsskifte, kan månedens bankavstemming på 1920 avvike. Se [TODO.md](TODO.md).
- **Ikke verifisert mot Fiken:** flere ting er bare testet mot en mock av API-et og må sjekkes i et testselskap, se [TODO.md](TODO.md):
  - at samme innboksdokument kan legges ved flere føringer,
  - hvilken id `Location`-headeren for fri posteringer gir.

## Periodisering

Periodisering er valgfritt og står av i eksempelkonfigurasjonen. For å slå det på, legg til `accrual` på `sale` og/eller `purchase`:

```json
"sale": { "account": "3000", "accrual": { "account": "2965", "startDate": "2026-10-01", "periods": 1 } }
```

## Hotellfakturaen

Konferansefakturaen fra hotellet (Hotel Brattøra AS, org.nr. 995 857 480, Clarion Hotel Trondheim) føres som **ett leverandørkjøp** med én linje per kategori og mva-sats. Oppskriften står under `hotel` i `regnskap.config.json`.

Forsiden i web-appen viser hotellets EHF-fakturaer under «Hotellfaktura». En lokal PDF som er hotellfakturaen åpnes også, og EHF-en med samme fakturanummer legges ved.

### Hva som leses

Fakturaen må ha tekstlag (den skannede proformaen fra 2025 støttes ikke).

- **Side 1:** fakturanummer, -dato, forfall, KID, sum per seksjon og mva-sats (Stay 12 %, Conference 25 %, …), mva-spesifikasjonen og fakturatotal.
- **Sidene etter:** én linje per vare med netto, mva og total, under seksjon og regning (`NO121S…`). Mva-satsen utledes av netto og mva. Antall leses fra teksten («889 x …» eller «889 × …»).
- **Romlinjene** («Stay») har rom (12 %) og frokost (25 %) på samme linje. De deles på de to satsene per linje og justeres så seksjonen stemmer på øret med side 1. Avviket før justering vises i kontrollene.
- **Navn:** romregningene har gjestens navn og romnummer. Bare regningsnummeret leses; navnene lagres, logges og vises ikke.

### Kategorier

| Kategori | Konto | Mva | Hva |
|---|---|---|---|
| Lokaler og stand | 6300 | 12 %, fradrag | Room Rental, saler, STAND, strøm |
| Servering til deltakerne | 4500 | 25 %, fradrag | Lunsj, pauser, «N x Food», frokostbuffet, brus til lunsj |
| Bar og fest | 4500 | 25 %, fradrag | POS - Banquet-regninger med øl/vin |
| Crew og frivillige | 5990 | uten fradrag | Pizza, kaffe, crew food (netto etter kreditt), brus og vann i små antall |
| Speakers' dinner | 7350 | uten fradrag | POS - Restaurant, og linjer med «middag» eller «dinner» |
| Hotellrom | 7140 | rom 12 % med fradrag, frokost 25 % uten | Stay |
| Fakturagebyr | 7770 | 12 %, fradrag | Fees |

Kontoene kan byttes per faktura: gjennomgangen har en nedtrekksliste med kontoene i Fiken (4000–8999). Endres de for godt, endre `account` i oppskriften.

**Linjer uten fradrag** føres med bruttobeløpet og mva-type `NONE` (ingen mva-behandling). Fiken-API-et har ingen innenlandsk «uten fradrag»-type for kjøp. Se [TODO.md](../TODO.md).

**Reglene** i `hotel.rules` foreslår kategori per linje; første regel som passer gjelder. En regel kan kreve seksjon, mva-sats, tekst (regex), at en linje i samme regning passer `billText` (f.eks. øl eller vin gjør hele regningen til festen), og `minCount`/`maxCount` for antall. Samme vare kan høre hjemme flere steder (brus til deltakerne eller til crew), så forslaget må ses over. Brus og vann i POS - Banquet foreslås etter antall: 100 stk. eller mer blir servering, færre blir crew. Andre varer der, og seksjoner reglene ikke kjenner (f.eks. «POS - Bar»), får ingen kategori.

- **Flytt** en hel regning eller én linje til en annen kategori. Bruk nedtrekkslisten ved regningen eller linjen.
- **Uplasserte linjer stopper føringen.** De havner aldri et sted i stillhet.

### Kontrollene

- Netto + mva = total på hver linje.
- Linjene per seksjon og sats mot side 1.
- Delingen av romlinjene mot side 1 (inntil 10 øre per linje).
- Side 1 per sats mot mva-spesifikasjonen, og grunnlag × sats mot mva-en.
- Mva-spesifikasjonen og alle linjene mot fakturatotal.
- Alle linjene har kategori; kjøpet er nøyaktig fakturatotal.
- Mva per sats i kjøpet mot mva-spesifikasjonen (inntil 1 kr), og aldri mer inngående mva enn fakturaen.
- Leverandøren på fakturaen er hotellet i oppskriften.
- EHF-en i Fiken har samme fakturanummer og total som PDF-en.

Mot Fiken: at hotellet finnes som leverandør, at kontoene finnes, at EHF-en finnes (for vedlegg), og at fakturaen ikke allerede er ført: et kjøp med fakturanummeret i referansen, et kjøpsutkast med det som fakturanummer, eller EHF-en bokført som kjøp i Fiken.

### Fra Min TDC

> **Ikke i bruk ennå.** Min TDC er ikke publisert, og nøkkelen er ikke satt. Kontrollen under er klar i koden, men ingen rapporter kommer fra Min TDC ennå.

Foredragsholdere og crew kan sende utlegg gjennom Min TDC ([trondheimdc-min](https://github.com/TrondheimDC/trondheimdc-min)), som laster rapporten rett opp i innboksen. Alle kan legge en fil i innboksen (den tar imot e-post også), så teksten «Min TDC» i beskrivelsen beviser ingenting. Min TDC signerer derfor hver rapport, og signaturen står sist i beskrivelsen:

```
Min TDC · Sum 3 450,50 kr · mintdc1 year=2026 roles=speaker,crew email=kari@privat.no login=kari@jobb.no sig=…
```

`email` er adressen på rapporten, en adresse personen har bekreftet i Min TDC. `login` er adressen de logget inn med, den som står på TDCs lister (står bare der når den er en annen). `sig` er en Ed25519-signatur over PDF-ens SHA-256 og feltene. Hashen står ikke i beskrivelsen: vi regner den ut fra PDF-en vi laster ned, så en endret eller byttet PDF gir feil signatur. Rapport-ID, navn, summer og kontonummer står i PDF-en og dekkes dermed også.

Rapporten er **verifisert fra Min TDC** når signaturen holder for PDF-en med Min TDCs offentlige nøkkel, og e-posten i PDF-en er `email` (uten hensyn til store og små bokstaver). Da er den like troverdig som en e-post fra den adressen, og personen er foredragsholder eller crew det året.

Gjennomgangen viser én av tre ting ved personen når rapporten har en signatur:

| | |
|---|---|
| **Fra Min TDC – verifisert** | Adressen, innloggingen hvis den er en annen, og rollene og året, f.eks. «foredragsholder 2026». |
| **Min TDC-signaturen stemmer ikke** | Signaturen holder ikke for denne PDF-en, er kuttet av, eller PDF-en har en annen e-post. Mulig forfalsket: behandle rapporten som ukjent avsender og sjekk med personen. |
| **Signert av Min TDC, men ikke sjekket** | Oppskriften mangler nøkkelen. |

Nøkkelen er `utlegg.minTdc.publicKey` i `regnskap.config.json`: Min TDCs offentlige nøkkel som base64 SPKI (`pnpm report-key` i trondheimdc-min skriver den ut). Bare den offentlige nøkkelen, aldri den private. Koden er `src/lib/min-tdc.ts`.

Uten signatur vises ingenting, og rapporten føres som før. Det er det vanlige for rapporter sendt på e-post eller fra utlegg.trondheimdc.no. Signaturen er informasjon til den som fører. Den endrer ikke føringen, og den godkjenner ingenting av seg selv.

### Føringen

Etter bekreftelse («Lag utkast» / «Bokfør»):

| | |
|---|---|
| Type | Leverandørkjøp på hotellet (leverandørreskontro 2400:xxxxx), **ikke betalt** |
| Dato / forfall | Fakturadato / forfallsdato fra fakturaen, med KID |
| Referanse | Fakturanummeret, f.eks. `90000000001` |
| Vedlegg | EHF-en (`ehfDocumentId`), ellers innboksdokumentet |

Betalingen føres ikke av verktøyet. Den kobles til kjøpet i Fiken når den kommer på banken.

## Utlegg

En utleggsrapport fra utleggsskjemaet ([trondheimdc-utlegg](https://github.com/TrondheimDC/trondheimdc-utlegg)) føres som **ett leverandørkjøp** med personen som leverandør og én linje per kategori. Økonomiansvarlig betaler kjøpet fra Fiken, og betalingen kobles i bankavstemmingen. Oppskriften står under `utlegg` i `regnskap.config.json`.

Forsiden i web-appen viser utleggsrapportene i innboksen under «Utlegg». En lokal PDF som er en utleggsrapport åpnes også.

### Hva som leses

Rapporten finnes i innboksen på `expense-report` i filnavnet (`inboxName`). Begge versjonene av skjemaet leses:

- **Format 2** (fra november 2026, `format-2` i PDF-metadataene): rapport-ID, personen, kontoen, antall kvitteringer, tabellen med kategorien personen valgte, og en side per kvittering. Formatet er beskrevet i `docs/pdf-format.md` i utlegg-repoet.
- **Format 1** (eldre): personen, kontoen og tabellen fra side 1. Kategorien gjettes fra beskrivelsen med reglene i oppskriften.

Mva-satsen leses fra teksten på kvitteringen når den har tekst. Et bilde har ingen tekst, og da brukes kategoriens sats. Kvitteringer i utenlandsk valuta får ingen norsk mva.

### Kategorier

Kategorien fra skjemaet brukes som den er. Uten den (format 1) foreslår den første regelen som passer en kategori. I gjennomgangen kan du flytte en kvittering til en annen kategori, velge mva-sats og bytte konto per kategori. `crew` og `representasjon` finnes ikke i skjemaet og må velges i gjennomgangen.

«Støtte til meetups» er penger foreningen gir til en annen part, for eksempel en meetup-gruppes Meetup.com-abonnement. Den holdes adskilt fra programvare foreningen bruker selv.

Om en kategori trekker fra mva (`deduct`), styres i oppskriften. Linjer uten fradrag føres med bruttobeløpet uten mva. For en kategori uten fradrag spør ikke gjennomgangen etter mva-sats, og satsen står ikke i linjeteksten i Fiken.

### Kontroller

- Kvitteringene mot summen i rapporten, og kjøpet mot summen.
- Alle kvitteringene har kategori, og mva-sats når kategorien trekker fra mva.
- Mva-satser som ikke er lest fra kvitteringen, må bekreftes (bare når kategorien trekker fra mva).
- Kvitteringer som nevner flere mva-satser (bare når kategorien trekker fra mva).
- Kvitteringer fra flere mva-terminer eller år.
- Kontonummer som ikke ble validert i skjemaet.
- Format 2: antall rader mot «Antall kvitteringer», og en side for hver kvittering.

Mot Fiken: personen finnes som leverandør (på e-post, ellers på navn), kontonummeret i Fiken er det samme som i rapporten, kontoene finnes, rapporten er ikke brukt som bilag, og kravet er ikke ført fra før.

### Føringen

| | |
|---|---|
| Type | Leverandørkjøp på personen (leverandørreskontro 2400:xxxxx), **ikke betalt** |
| Leverandør | Personen. Finnes den ikke, legges den inn med navn, e-post og norsk kontonummer. Mangler kontakten e-post eller kontonummer, fylles de inn fra rapporten. |
| Dato | Utleggsrapportens dato (siste kvitterings dato om rapporten ikke har dato). Er en kvittering fra et tidligere år, får du en merknad om å periodisere kostnaden tilbake. Den stopper ikke føringen. |
| Fakturanr. / forfall | Ingen. Et utlegg er ingen faktura. `Utlegg <rapport-ID> <navn>` (format 1: `Utlegg <dato> <navn>`) vises bare i gjennomgangen. Et krav som alt er ført, kjennes igjen på personen, datoen og summen. |
| Linjer | Én per kategori (og konto og mva): `Reiseutlegg - Kari Nordmann`. Teksten står som `lineText` på kategorien i oppskriften, ellers `Utlegg`. Huk av «Egen linje i Fiken» på en kvittering for å skille den ut: `Reiseutlegg - Kari Nordmann: #3 Taxi Værnes`. Teksten kan byttes til personens egen («Personens tekst»: beskrivelsene fra skjemaet) eller skrives om i feltet; «Standardtekst» tar standarden tilbake. |
| Valuta | Utbetalingsvalutaen. Et krav i EUR føres i EUR, og Fiken regner om til NOK. Et IBAN lagres ikke på kontakten; det står i rapporten. |
| Vedlegg | Utleggsrapporten |

## Vipps

Perioderapporten fra Vipps MobilePay-portalen (PDF) gir to deler, som kan føres hver for seg:

- **Salg:** ett salg per salgssted og dag, som ekstern faktura på Vipps MobilePay AS, betalt til Vipps-kontoen i Fiken samme dag. Uten `customer` i oppskriften blir det kontantsalg.
- **Oppgjør:** én fri postering per utbetaling, med utbetalingen fra Vipps-kontoen til banken og Vipps' gebyr på gebyrkontoen.

Fikens Vipps-kobling fører oppgjørene selv når den er på. Da kjenner gjennomgangen dem igjen og viser dem som ført, så bare salgene føres. Slås koblingen av, fører appen oppgjørene også. Oppskriften står under `vipps` i `regnskap.config.json`.

Send perioderapporten til innboksen i Fiken. Fanen «Vipps» viser rapportene der (`inboxName` i filnavnet), og rapporten legges ved hvert bilag fra innboksen. En lokal PDF kan også åpnes under «Ad hoc»; da lastes den opp og legges ved.

### Hva som leses

Perioden og «Daglige totaler»: per salgssted (MSN eller Vippsnummer) én rad per bokføringsdato med belastninger, refusjoner, gebyrer og utbetaling. «Totaler for perioden» brukes til kontrollene. En rad med utbetaling avslutter et oppgjør: alle dagene for salgsstedet siden forrige utbetaling. Det som er solgt etter siste utbetaling, er ikke utbetalt ennå.

Ta rapporten fra forrige utbetaling. Starter den midt i et oppgjør, mangler gebyret for dagene før, og det oppgjøret føres ikke herfra.

### Kontroller

- Dagene mot salgsstedets rad i totalene: belastninger, antall betalinger, refusjoner, gebyrer og utbetalt.
- Salgene mot belastninger minus refusjoner for hele rapporten.
- Salg minus gebyr mot utbetalt per salgssted og per oppgjør. Er noe ikke utbetalt ennå, er det en merknad, ikke et avvik.
- Saldoen på Vipps-kontoen i dag, og hva den blir etter føring, mot det Vipps ikke har utbetalt. Går den ikke opp, mangler trolig et oppgjør i Fiken. Det er en merknad.

Mot Fiken: Vipps-kontoen, bankkontoen, inntektskontoen og gebyrkontoen finnes, og ingenting er ført fra før.

- **Salg** kjennes igjen på dag, beløp og at det er betalt til Vipps-kontoen (eller på salgsnummeret, uten kunde), et utkast på dato og beløp, og et annet salg ført for hånd på at det er betalt til Vipps-kontoen samme dag. Eksakte treff tas først, så to salgssteder samme dag ikke blandes.
- **Oppgjør** kjennes igjen på at utbetalingsbeløpet er ført ut av Vipps-kontoen fra tre dager før til 14 dager etter Vipps' dato, uansett hvem som førte det. Fiken-koblingen fører på dagen pengene kom i banken, noen dager etter.

Det som er ført, føres ikke igjen, og resten av rapporten kan føres.

### Føringen

| | Salg | Oppgjør |
|---|---|---|
| Type | Ekstern faktura på Vipps MobilePay AS (`customer`), betalt til Vipps-kontoen (`paymentAccount`) samme dag | Fri postering |
| Tekst | Ingen fakturanr. (Vipps sender ingen faktura). Linje `Vipps-salg 18.10.2030 (12345)` (`lineText`). Et ført salg kjennes igjen på dag, beløp og Vipps-kontoen. | `Vipps-oppgjør 12345 31.10.2030` |
| Dato | Bokføringsdatoen i rapporten | Utbetalingsradens bokføringsdato |
| Beløp | Belastninger minus refusjoner den dagen, på inntektskontoen og med mva-satsen fra oppskriften. Begge kan byttes i gjennomgangen. | Utbetalingen: debet bank (`bankAccount`), kredit Vipps-kontoen. Gebyret: debet `feeAccount` (7770, uten mva), kredit Vipps-kontoen. |
| Utkast | Salgsutkast | Åpen fri postering |
| Vedlegg | Perioderapporten | Perioderapporten |

Rapporten sier ikke hva som ble solgt. Mva-satsen må derfor velges riktig i gjennomgangen. Selger dere ting med ulik sats, føres dagen for hånd.

Rapporten viser Vipps' dato for utbetalingen, ikke dagen pengene kom i banken. Fiken kan derfor trenge en manuell match av banklinjen mot oppgjøret.
