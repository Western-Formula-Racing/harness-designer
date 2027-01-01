# Harness Designer

Editor di schemi di cablaggio auto: formboard con fascio a doppia linea, connettori, tabelle cavità,
verifica di coerenza e distinta fili.

[![CI](https://github.com/0xDevDav/harness-designer/actions/workflows/ci.yml/badge.svg)](https://github.com/0xDevDav/harness-designer/actions/workflows/ci.yml)
[![Licenza: MIT](https://img.shields.io/badge/Licenza-MIT-blue.svg)](LICENSE)

**[Demo dal vivo](https://0xdevdav.github.io/harness-designer/)** · [English](README.md)

È un sito statico: nessun backend, nessun account, nessuna registrazione, nessun dato che esce dal browser.
Il disegno vive nel tuo computer e si archivia in un file `.json` che resta tuo.

![Il foglio e lo schema affiancati, con un cablaggio motore a quattro cilindri](docs/images/overview.png)

_Lo schema di esempio incluso, nelle due viste: il foglio a sinistra, lo schema a destra. È il cablaggio
motore di un 1.4 benzina a quattro cilindri: batteria e fusibile principale, scatola fusibili,
alternatore, centralina su due connettori, quattro iniettori e quattro bobine, i sensori, due coppie
accoppiate e il passaparete fino al quadro. Ventiquattro pin-out, oltre settanta fili, e nessun problema
nella verifica. Un filo scelto in una vista si accende anche nell'altra: qui l'alimentazione dell'abitacolo,
dalla scatola fusibili al passaparete, con tutti i rami che percorre accesi lungo il fascio._

## Che cosa fa

| Funzione                    | Descrizione                                                                                                                                                                                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Disegno formboard**       | Fascio a doppia linea, calze di giunzione, simboli di terminale, etichette inline per fusibili, corrugato e nastro                                                                                                                           |
| **Squadrato o libero**      | Rami tenuti in orizzontale e verticale con l'angolo che si forma da sé, oppure liberi, con punti di piega dove serve                                                                                                                         |
| **In scala**                | Lo attivi e ogni ramo è lungo quanto dice la sua misura. Cambi una lunghezza e il disegno la segue                                                                                                                                           |
| **I fili dentro il fascio** | Selezioni un ramo o un connettore e i fili che ci passano vengono disegnati dalle tabelle cavità, ognuno sulla sua corsia e col suo colore                                                                                                   |
| **Colori dei fili**         | I fili multicolore sono resi come sono davvero: il primo colore è il fondo, gli altri sono bande che lo attraversano, inclinate come se ci fossero avvolte                                                                                   |
| **Vista schema**            | Lo stesso cablaggio letto come circuiti: un riquadro per connettore, un filo per collegamento. Da sola, o accanto al foglio, dove quello che scegli in una vista si accende anche nell'altra                                                 |
| **Reti**                    | Dai a una rete un nome e un colore una volta sola, e ogni suo pin prende quel colore. Colleghi tutta la rete in un colpo e la evidenzi nelle due viste                                                                                       |
| **Moduli**                  | Disegna la centralina o ogni altra scatola in cui il cablaggio si innesta, indica la rete di ogni pin e vedi subito quali sono collegati male                                                                                                |
| **Cavi**                    | Doppini intrecciati, cavi schermati e multipolari: tagliati in un pezzo solo, con il punto in cui lo schermo va a massa                                                                                                                      |
| **Tabelle cavità**          | Pin-out compilati direttamente sul foglio, legati al loro connettore                                                                                                                                                                         |
| **Collegamento automatico** | Scrivi una destinazione e la cavità corrispondente all'altro capo si compila da sé, colore e sezione compresi                                                                                                                                |
| **Giunti**                  | Due connettori accoppiati: lì il filo finisce e ne comincia un altro, quindi il colore può cambiare e la verifica lo sa                                                                                                                      |
| **Verifica di coerenza**    | Incroci che non tornano, cavità mancanti, riferimenti a senso unico e caratteristiche discordanti, ognuno cliccabile                                                                                                                         |
| **Regola dei due capi**     | Lo stesso colore in tre o più connettori è segnalato per l'errore di cablaggio che è. Fanno eccezione i fili di un colore che arrivano allo stesso splice, il nero perché è la massa e i colori che il disegno esclude nel pannello Verifica |
| **Distinta fili**           | Generata dalle tabelle, coppie speculari deduplicate, con le misure di taglio, esportabile in CSV                                                                                                                                            |
| **Bilingue**                | Italiano e inglese, si cambia al volo, nomi dei colori compresi                                                                                                                                                                              |
| **Plugin**                  | Comandi, regole di verifica, esportazioni, simboli connettore e nomi colore, senza ricompilare                                                                                                                                               |
| **Palette dei comandi**     | `Ctrl+K` per ogni azione con la sua scorciatoia                                                                                                                                                                                              |
| **Chiaro e scuro**          | Il foglio resta chiaro in entrambi, perché è quello che si stampa                                                                                                                                                                            |
| **Pronto al tocco**         | Pizzico, trascinamento e menù offcanvas su tablet e telefono                                                                                                                                                                                 |
| **File unico**              | Un solo file HTML che si apre con doppio clic, senza alcun server                                                                                                                                                                            |

## Avvio rapido

**Senza terminale:** installa [Node](https://nodejs.org) una volta, poi fai doppio clic su `start-mac.command` su Mac o `start-windows.bat`
su Windows. Installa quello che manca, avvia il programma e apre il browser. Chiudi la finestra per fermarlo.

Serve Node 22.12 o superiore, e solo per compilare: quello che esce è statico.

```bash
git clone https://github.com/0xDevDav/harness-designer.git
cd harness-designer
npm install
npm run dev        # http://localhost:5173
```

| Comando                    | Cosa fa                                      |
| -------------------------- | -------------------------------------------- |
| `npm run dev`              | Server di sviluppo con ricarica immediata    |
| `npm run build`            | Controllo dei tipi e sito statico in `dist/` |
| `npm run build:standalone` | Un solo file `dist-standalone/index.html`    |
| `npm test`                 | Vitest sul core                              |
| `npm run typecheck`        | `tsc --noEmit`                               |
| `npm run lint`             | ESLint                                       |

Non ci sono dipendenze a runtime: il programma esce come file semplici e si installa via FTP.

## Come si usa

**Seleziona e sposta è sempre attivo.** Clic per selezionare, trascina per spostare nodi, tabelle ed
etichette; trascina il vuoto per la vista, rotella per lo zoom. Gli stessi gesti valgono con le dita. Due connettori accoppiati si
spostano insieme; tieni premuto _Maiusc_ per trascinarne uno solo.

| Azione                         | Come                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| Disegnare un ramo              | Tasto destro sul vuoto → _Inizia un ramo qui_, oppure `B`         |
| Modificare qualsiasi cosa      | Doppio clic sul foglio                                            |
| Aggiungere un'etichetta inline | Tasto destro su un ramo → _Aggiungi etichetta inline qui_         |
| Compilare un pin-out           | Doppio clic su una cella, `Tab` per la successiva                 |
| Scegliere il colore di un filo | Doppio clic sulla cella colore: tavolozza IEC 60757 e DIN 47002   |
| Copiare e incollare            | `Ctrl+C`, poi `Ctrl+V` ne mette una uguale dov'è il puntatore     |
| Sceglierne più di uno          | `Ctrl+clic`, poi tasto destro per ciò che vale su tutto il gruppo |
| Annullare                      | `Ctrl+Z`, e ogni modifica è un solo passo                         |

**Non c'è una barra laterale**: le proprietà si modificano dove sono disegnate, il resto sta nel menù del
tasto destro.

### Vista tabelle

Scegli **Tabelle** nel menu della vista per scrivere un cablaggio come un unico foglio di tabelle, prima di disporlo. Ogni
connettore è lì con il suo numero, il nome, i pin e la figura, uno sotto l'altro.

- **+ Aggiungi connettore** in fondo crea il successivo. Scrivi il nome, poi premi **Scegli il tipo di connettore** per
  avere pin e figura.
- È lo stesso disegno del foglio, quindi una modifica in uno è anche nell'altro. Un connettore aggiunto qui aspetta sul
  foglio, sotto il disegno, di essere messo a posto e unito con i rami.
- Clic su una cella e ci si sposta con le frecce o `Tab`. Per modificarla scrivi, premi `Invio` o fai doppio clic; `Canc`
  la svuota. Su **Rete** e **Verso** quello che scrivi va nella casella di ricerca dell'elenco.
- Doppio clic su un nome per rinominare il connettore ovunque sia scritto. Clic destro per righe, colonne ed eliminarlo.
- I numeri seguono l'ordine dell'elenco: eliminando un connettore, quelli dopo scalano di uno.
- `+` e `-` cambiano la dimensione del testo, e `F` la ripristina.

### Dove tenere i disegni

Salvali nella cartella `saves`. Il primo **Salva** chiede un nome, poi ogni modifica va da sola in quello stesso file,
anche dopo aver ricaricato la pagina o chiuso il browser.

- **Chrome ed Edge** salvano in qualunque cartella. Riaprendo la pagina il browser può chiedere di nuovo il permesso.
- **Safari e Firefox** salvano nella cartella `saves`, se il programma è avviato con `npm run dev` o `npm run preview`.
  Su un sito pubblicato possono solo scaricare una copia.

Git ignora tutto quello che contiene, quindi scaricare una nuova versione non li tocca.
Sono solo sul tuo computer: tienine una copia altrove.

### Modificare insieme

Con un piccolo server proprio, come un Raspberry Pi, una squadra apre lo stesso disegno a un indirizzo web e lo modifica nello
stesso momento, senza installare nulla. Come si comporta: **[docs/LIVE.md](docs/LIVE.md)**. Come si prepara:
**[deploy/README.md](deploy/README.md)** (in inglese).

### La destinazione di un filo

Doppio clic sulla cella **Verso**, scegli il connettore e poi il pin.

- Se il filo è su una rete, prima vengono i connettori e le giunzioni già su quella rete, e tra questi quelli con un pin
  libero su di essa. Poi i connettori a cui questo è unito dai rami, e poi gli altri del disegno. Ognuno dice quanti pin ha
  liberi. Una giunzione o un capocorda non ha pin: basta sceglierlo.
- **Cerca** nella casella in cima, o premi prima `/`. `Invio` prende la voce evidenziata. Oppure premi una lettera per
  andare al primo connettore che inizia così, e di nuovo per il successivo. I pin si trovano per numero o per rete. Gli
  elenchi delle reti, dei cavi e dei connettori a cui collegare una tabella funzionano allo stesso modo.
- Se il filo è su una rete, i pin liberi della stessa rete vengono prima. Un pin che ha già un filo è in grigio e dice
  dove va.
- Si scrivono insieme tutti e due i capi. Scegliere un altro posto sposta il filo, e **Nessun filo** lo toglie da
  entrambe le tabelle.
- Un filo che va a una giunzione mostra i pin dall'altra parte: **Verso** `S1 → ECU`, **PIN** `18`. La parte in grigio è calcolata e
  segue i collegamenti.
- Per ricominciare un pin, clic destro sulla riga e **Svuota pin**. Il filo sparisce ai due capi, e nella riga resta
  solo il numero del pin. Se il pin ha due fili la voce è **Svuota il filo verso …**, e sparisce solo quello.
- Doppio clic su **PIN** per cambiare solo il pin. **Scrivi…** apre la cella per scriverci dentro.

Si scrive in due modi, entrambi capiti:

```
Verso = "C3.3"                una sola colonna
Verso = "C3"  +  PIN = "3"    divisa in due
```

Compili un capo e l'altro si compila da sé. Se la cavità di arrivo punta già altrove il conflitto viene
segnalato e non si sovrascrive nulla: perdere un collegamento in silenzio è peggio che non crearlo.

### Tipi di connettore e piedinatura

La riga **Tipo** di una tabella cavità dice che connettore è. Il tipo dà alla tabella i suoi pin, con i nomi che usa
il costruttore.

1. Doppio clic sulla riga **Tipo** e scegli il connettore. Basta qualche parola: `dtm 4 spina`, `hdp 24-47 maschio`.
2. Premi la freccia in fondo alla riga per vedere il connettore nella tabella.
3. Clic su un pin per trovarne la riga e accenderne la rete, o su una riga per trovarne il pin.

- La figura è sempre il **lato fili**, quello da cui entrano i fili, come lo vedi quando crimpi e inserisci.
- Un pin è pieno del colore del suo filo. Uno vuoto è un foro tratteggiato, con un anello colorato quando aspetta un
  filo di quel colore; in uno pieno l’anello è il tracciante. Due fili in un pin ne prendono metà ciascuno. Passa sopra
  un pin per leggerne la rete e dove va il filo.
- Cambiando tipo restano i pin che i due connettori hanno in comune. Se ne sparirebbe uno in uso, viene chiesto prima.
  Se il nuovo connettore li chiama tutti in altro modo, come `RED` e `BLK` per 1 e 2, puoi rinominarli, fili
  compresi, per colore del filo nel Powerpole e in ordine negli altri: controlla l’elenco prima di accettare.
- Un connettore con un tipo ha sempre tutti i suoi pin, usati o no: le righe non si aggiungono, non si eliminano e non si
  rinumerano, e un CSV che nomina altri pin non viene importato. I fili si spostano comunque da un pin all'altro. Per un
  connettore tuo, scegli nessun tipo.
- Aprire la figura sposta la tabella che coprirebbe, chiuderla la rimette al suo posto.
- La **Verifica** segnala i pin che il connettore non ha e le metà accoppiate che non si innestano, per esempio una
  chiave A in una chiave B.
- Una tabella di prima dei tipi non ha la riga Tipo: clic destro e _Tipo di connettore…_.
- La figura fa parte del disegno: se è aperta viene salvata, esportata e stampata.

**Per vedere solo il connettore**, premi il pulsantino a forma di connettore nel titolo della tabella. Le righe
spariscono e resta la figura; passando su un pin si legge che cos'è e dove va: `24V → ECU`. Lo stesso pulsante riporta la
tabella.

- Il nome è la rete del pin, o la sua cella Funzione o Segnale se non ha una rete. Un filo che passa da una giunzione
  viene seguito fino ai connettori dall'altra parte.
- La destinazione è il nome del connettore sul disegno: chiamalo `ECU` o `LINPOT` per leggere quello.
- Un bordo rosso vuol dire che una riga ha un errore. Anche stampe ed esportazioni mostrano solo la figura, senza la
  piedinatura.

| Connettore          | Tipi                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| TE Superseal 1.0    | 26 (3-1437290-7) e 34 (4-1437290-0), i due che si innestano nel connettore da scheda 6437288-3                                           |
| Molex Micro-Fit 3.0 | Due file, da 2 a 24 (43025), e una fila, da 2 a 12 (43645), con le metà maschio 43020 e 43640. I connettori da scheda sono 43045 e 43650 |
| Molex Ultra-Fit     | Due file, da 4 a 16 (172258), e una fila, da 2 a 8 (172256), con le metà maschio 216945 e 202569                                         |
| Molex CMC           | 48, nero (64320-3311 e 64320-1311, quello dell'inverter Cascadia CM200DZ) e marrone (64320-1319 e 64320-3319)                            |
| Deutsch DTM         | 2, 3, 4, 6, 8 e 12, spina e presa; 8 e 12 con chiavi da A a D                                                                            |
| Deutsch HDP20       | Le 19 disposizioni del catalogo, corpi 18 e 24, da 6 a 47 cavità, con contatti femmina o maschio                                         |
| M12                 | 5, codifica A, femmina e maschio                                                                                                         |
| D-sub               | DB9, femmina e maschio                                                                                                                   |
| Anderson Powerpole  | 2, rosso e nero, con le cavità `RED` e `BLK`. I due si uniscono in un verso o nell’altro, quindi conta il colore                         |

I tipi sono dati in `src/core/connectortypes.ts`: un altro connettore è un’altra voce lì.

### Ridurre le tabelle dei pin

Premi il **–** in fondo al titolo di una tabella dei pin e si riduce a un'etichetta col nome sotto il suo connettore. Un
clic sull'etichetta la riapre.

- L'etichetta si muove col connettore, e la tabella si riapre nello stesso posto accanto a lui. Se intanto lì c'è
  qualcosa, si apre nel posto libero più vicino.
- Clic destro sul vuoto per **ridurle o aprirle tutte** insieme.
- Una tabella ridotta è sempre nello schema, nella distinta fili e nella verifica. Un bordo rosso sull'etichetta vuol
  dire che una sua riga ha un errore.
- Stampe ed esportazioni mostrano quello che c'è a schermo: apri le tabelle i cui pin servono su carta.

### Reti

Una rete è un insieme di pin che sono un solo punto elettrico: `24V`, `GND`, `CAN_H`. L'elenco appartiene al
disegno, con i nomi e i colori che gli dai tu.

1. Premi `N` o **Reti** nella barra, scrivi un nome e premi **Aggiungi**. Clic sul campione per scegliere il
   colore. La prima rete aggiunge anche una colonna **Rete** a ogni tabella cavità.
2. Doppio clic su una cella della colonna **Rete** e scegli la rete. Il filo ne prende il colore, e con lui
   tutto ciò a cui il pin è già collegato, attraverso giunzioni e connettori accoppiati.
   - **Cerca**: scrivi nella casella in cima all'elenco, o premi prima `/`. L'ultima ricerca è ancora lì sul pin dopo,
     selezionata: Backspace la cancella, e scrivendo se ne inizia un'altra. `Invio` prende la rete evidenziata.
   - **Vai a una lettera**: con l'elenco attivo, premi una lettera per andare alla prima rete che inizia così, e di nuovo
     per la successiva. `Tab` passa dalla casella all'elenco e viceversa.
   - Anche il pannello **Reti** ha una casella di ricerca sopra le schede, che ricorda l'ultima ricerca.
3. Scegli come unire i pin e premi **Collega**. Vengono aggiunti solo i fili che mancano.

| Uniti con         | Che cosa fa Collega                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Giunzione**     | Un filo solo per due pin. Da tre in su, una giunzione nel nodo migliore, con ogni filo tagliato lì                              |
| **Fili separati** | Un filo per ogni pin dal connettore che scegli, per esempio una scatola fusibili. Prima il pin scelto, poi gli altri suoi       |
| **In cascata**    | Ogni connettore collegato al successivo, nell'ordine che dai. È il modo giusto per il CAN, che non va giuntato in un punto solo |

**Splice su un filo o sul bus CAN.** Clic destro su un ramo del fascio → **Aggiungi splice…** per un filo, o **Aggiungi splice
CAN…** dove passano insieme H e L. Scegli la rete, se ne passa più d'una, a che distanza va lo splice e a che cosa si collega:
connettore, pin e lunghezza della derivazione. Puoi lasciare tutto vuoto e collegarlo più tardi con clic destro sullo splice →
**Collega a un connettore…**.

- La distanza serve solo a mettere lo splice sul disegno. La lunghezza scritta per una derivazione è quella del suo filo e va
  nella colonna **Lunghezza**. Quelle dei due tratti si scrivono nelle tabelle dei pin. Per un connettore che è già su un ramo
  non c'è derivazione da scrivere.
- Lo splice ha una tabella ridotta accanto, con una riga per ogni filo: in `1`, o in `H` e `L` per un bus. Un filo da uno
  splice al successivo è `S1.1 → S2.1`.
- Un cavo è tagliato quando lo sono tutti i suoi fili: `CAN1` prosegue come `CAN1-2`. Se ne giunti uno solo fra più, resta intero.
- **Eliminando lo splice** il filo o il bus viene riunito, e il resto che vi arrivava scollegato. Se vi erano collegati più
  connettori, tutti i suoi fili vengono scollegati.
- **Collega** e **Ricollega…** non toccano una rete con uno splice così, perché la porterebbero tutta in un punto solo.

**Vedere tutto il bus CAN.** Clic destro su uno splice CAN, su un connettore del bus o su un ramo in cui passa → **Vedi bus
CAN…**. È anche in **Vedi bus** sulla scheda della rete e nella palette dei comandi. La finestra mostra la dorsale da un capo
all'altro con tutti gli splice e i nodi che ne derivano, la lunghezza e il cavo di ogni tratto e l'elenco dei fili pin per
pin. In rosso ci sono i fili H o L mancanti, le parti non collegate, gli anelli e i pin della rete non collegati. Un clic su
uno splice o un connettore lo mostra sul foglio. Le prime due righe di `H` di uno splice sono la dorsale, le altre derivazioni.

- **Evidenziare una rete**: clic sul suo nome in una tabella cavità, su un suo filo nello schema, o su
  **Evidenzia** nel pannello. Il resto si attenua. Una linea tratteggiata è un filo che manca ancora. `Esc` o
  un clic nel vuoto la spegne. L'evidenziazione non finisce mai in esportazioni e stampe.
- **Cambiare il colore di un solo filo**: scegli un altro colore come sempre. Un angolo piegato dice che è
  diverso dalla rete, e la verifica lo elenca. _Usa il colore della rete_ nel menù del tasto destro lo rimette.
- **Due fili in un pin** (cascata, fili separati) sono due righe con lo stesso numero di cavità. **Rimuovi il filo verso …**,
  nel menu del clic destro, toglie il filo che nomina e la sua riga, e lascia l'altro. Su un pin dell'immagine del connettore il menu elenca entrambi i fili.
- **Ricollega…** toglie i fili della rete e li rifà, per esempio dopo aver cambiato il modo di unirli. Un colore cambiato a mano resta al suo pin, a meno che il pin non perda un secondo filo. Se un filo andrebbe perso, o un pin ne ha uno che va altrove, non cambia nulla e il messaggio dice quali pin.
- **Un disegno che ha già una colonna Rete** resta com'è finché non lo chiedi: apri **Reti** e premi _Usa queste
  reti_. Importare un CSV con una colonna Rete lo fa da sé.
- **La verifica** segnala reti collegate fra loro, reti non del tutto collegate e colori diversi.
- **Dove va una giunzione nuova**: nel nodo che richiede meno filo. Se non ce n'è, il ramo più lungo viene
  diviso a metà, e la lunghezza con lui: correggi le due misure se la giunzione va altrove. Il rametto che la
  mostra è `0 mm`, perché la giunzione sta dentro il fascio. Il posto e le lunghezze, prima e dopo, si vedono in
  anticipo, e nulla cambia finché non accetti.

### Connettori accoppiati

Due connettori che si innestano uno nell'altro, come un passaparete o la spina di un sensore.

- **Clic destro su un connettore → Aggiungi la controparte** crea l'altra metà: innestata, con gli stessi pin sulle stesse
  reti, e del tipo che vi entra quando è noto (una spina DTM 12 riceve una presa DTM 12). Si chiama `BSPD_MATE` finché non
  la rinomini. Fili, cavi e note non vengono copiati, perché sono dell'altro lato.
- **Accoppia con…** ne sceglie uno già nel disegno, prima quelli del tipo giusto. Oppure `Ctrl+clic` sui due e clic destro
  → **Accoppia i due connettori**. Restano dove sono, con una freccia fra loro finché non li avvicini.
- **Ogni pin deve essere sulla stessa rete sulle due metà.** Dove non lo è, sull'accoppiamento c'è il segno giallo dei
  moduli: clic per vedere ogni pin con la rete dei due lati e andare alla sua riga. La **Verifica** elenca gli stessi pin
  come errori.
- Un pin senza rete prende da sé quella che ha di fronte. Due reti diverse non vengono mai cambiate: quale sia giusta lo
  dici tu.
- Le stesse voci sono nella vista tabelle, e **Separa** li divide.

### Moduli

Un modulo è una scatola in cui il cablaggio si innesta: una centralina, un display, un inverter. Dice che cosa accetta ogni suo pin, e il connettore che vi innesti viene confrontato con quello.

1. **Inserisci → Modulo**, dagli un nome e premi **Aggiungi connettore** per ogni connettore del cablaggio che vi si
   innesta. Uno che non è in elenco è **Un altro connettore…**, con quanti pin vuoi.
2. Di' che cosa accetta ogni pin, oppure premi **Incolla elenco pin** e incollalo da Excel: pin e tipo o rete, con in mezzo la rete della scheda se ce l'hai. Una rete che il disegno non ha non viene inventata: va in **Rete scheda**.
   - **Qualsiasi rete di un tipo** (`GROUND`, `SIGNAL`…) è ciò che serve a quasi tutti i pin. Un pin così può restare vuoto.
   - **Solo questa rete** è per un pin in cui conta quale, come `BSPD_OK`. Quello deve avere un filo.
3. Trascina un connettore del cablaggio sulla sua presa e rilascia. Si innesta, e da lì in poi si sposta con il modulo.
4. `R` ruota di un quarto di giro in senso orario il modulo selezionato, con ciò che vi è innestato.

**Da Altium**, trascina invece nella finestra del modulo la netlist della scheda (Design → Netlist For Project → Protel):

- Spunta i componenti che sono connettori del cablaggio. Un connettore noto, come TE 6437288-3, crea da sé quelli del
  cablaggio, da 34 e da 26 pin. Per gli altri ti chiede che cosa vi si innesta, una volta per ogni codice.
- **Pin scheda** è il pin della scheda su cui è ogni pin del cablaggio. Controllalo una volta sul connettore vero: una
  netlist non dice come è numerato, e cambiandolo la rete giusta viene con lui.
- Che cosa accetta un pin viene proposto dal nome che ha sulla scheda, `GROUND` per `GND`, `PWR_SW` per `HSD1` e `5V_SIGNAL` per `5VIO1`, da confermare uno per uno o tutti insieme.
- Il tipo scelto per un pin viene proposto ai pin simili di quel connettore: scegli `5V_SIGNAL` per `AIN1` e ogni altro `AIN` non ancora confermato lo propone.
- Trascina una netlist più recente per vedere ogni pin cambiato. Che cosa accetta un pin segue la rete della scheda; dove i suoi pin sono per reti diverse, uno cambiato resta da impostare di nuovo.
- Dove la scheda unisce più pin, basta un filo su uno di loro.
- Il file viene letto nel browser e non è inviato da nessuna parte.

**I tipi di rete** sono `PWR_24V`, `PWR_5V`, `PWR_SW`, `GROUND`, `SIGNAL`, `5V_SIGNAL` e `SAFETY_LOOP`. Ogni rete ne ha uno:
viene dal nome quando il nome lo dice (`APPS_GND`, `HORN_24V_SW`), altrimenti si imposta sulla sua scheda in **Reti**. Una rete
senza tipo non viene verificata per tipo, e lo dicono sia il modulo sia la **Verifica**. `SIGNAL` e `5V_SIGNAL` non sono
la stessa cosa: una rete dell'uno su un pin per l'altro è un errore, in entrambi i sensi. Anche le reti CAN sono `SIGNAL`, quindi un pin CAN vuole la rete stessa, `CAN_H` o `CAN_L`.

- **Un segno giallo sul connettore** vuol dire che un pin è su una rete o un tipo diverso da quello che il modulo vuole, o non ha filo. Clic per vedere quale, e **Vai al pin** per la sua riga, che porta lo stesso segno. Sparisce appena uno dei due
  lati viene corretto. Non si esporta né si stampa, e la **Verifica** elenca gli stessi problemi.
- **Per staccarlo** trascina via il connettore, o usa il clic destro. Entra solo un connettore del tipo giusto; uno di cui
  non hai scelto il tipo entra ovunque.
- **Riempi il connettore dal modulo** mette le reti del modulo sui pin del cablaggio che non ne hanno. Non cambia mai un pin
  che ne ha già una: quella è una differenza che spetta a te risolvere.
- **Salva nei miei moduli** tiene il modulo in questo browser, e Inserisci → Modulo lo propone in ogni disegno.
- Con il disegno **in scala**, il ramo di un connettore innestato non è in scala: il connettore sta dove sta il modulo.

### Configurazione del progetto

Un solo file con le impostazioni di un progetto, per far partire ogni cablaggio della stessa auto dagli stessi elenchi.

- **File → Salva configurazione** chiede un nome, per esempio `WFR27_HARNESS_CONFIG`, e che cosa metterci: le reti con
  colore, sezione e tipo, i valori predefiniti e l'unità dei fili, i cavi, e ogni modulo con i suoi pin.
- Non contiene connettori, fili né disposizione.
- **File → Importa configurazione** la aggiunge al disegno aperto. Dove il disegno dice altro, elenca le differenze e
  chiede che cosa tenere. Non toglie niente, e un solo annulla riporta tutto com'era tranne i moduli, che restano nel browser.
- Legge le impostazioni anche direttamente da un altro cablaggio.

### Valori predefiniti

**Predefiniti** nella barra imposta sezione e colore del filo del disegno. Sono salvati nel suo file.

- Li ha subito ogni pin **in uso**, con una rete o un filo, in ogni tabella. I pin liberi restano vuoti, perché ogni
  filo di una tabella viene contato.
- **Una rete può avere una sezione sua**: scrivila nella sua scheda in **Reti**, per esempio 14 AWG per `24V`. Vale al posto
  di quella del disegno.
- Cambiare un valore cambia i pin che lo usavano. Una cella in cui hai scritto altro resta, e una sezione che non è quella
  della rete ha un angolo piegato.
- Per lasciare vuota una cella, scrivi un trattino.

### Doppini e cavi schermati

Un cavo è un gruppo di fili comprati e tagliati in un pezzo solo. Prima collega i fili, poi:

1. Premi **Cavi** nella barra, scrivi un nome come `CAN1`, scegli il tipo e premi **Aggiungi**.
2. Aggiungi i fili dall'elenco nel pannello. Puoi anche fare clic destro su un filo nello schema e scegliere _Metti in
   un cavo…_, o doppio clic sulla sua cella **Cavo**.
3. Per un cavo schermato spunta il capo in cui lo schermo va a massa e scrivi dove va il filo di schermo: un pin, una
   giunzione o `guscio`. Di solito si mette a massa un capo solo; con entrambi compare un avviso.

- Un cavo va da un connettore a **un** altro. In una cascata CAN ogni tratto è un cavo a sé: `CAN1` dalla centralina al
  cruscotto, `CAN2` dal cruscotto alla pompa.
- Lo **schema** segna i due capi di un cavo: un anello pieno è uno schermo, uno tratteggiato no, e una croce è
  l'intreccio. TP è un doppino, TSP un doppino schermato, SCH schermato, MP multipolare.
- La **distinta fili** mostra il cavo come una sola riga numerata con una sola misura di taglio, e sotto i suoi fili
  (`5a`, `5b`) senza misura, così nessuno li taglia come fili sciolti. Per un cavo schermato la riga dice anche che cosa
  fare dello schermo a ogni capo.
- **La verifica** segnala fili che vanno in posti diversi, un numero di fili sbagliato, e schermi a massa a nessun capo
  o a entrambi.
- **Ricollegare una rete** toglie i suoi fili dai cavi, perché possono non andare più fra gli stessi connettori.
  Rimettili dopo.
- La misura di taglio è quella scritta per uno dei suoi fili. Se ne hanno di diverse, il cavo non ne ha. Non aggiunge nulla per l'intreccio o per la sguainatura.

### Lunghezze dei fili

Una tabella dei pin ha una colonna **Lunghezza (mm)**. Scrivi a quanto va tagliato il filo, a uno dei due capi, e anche
l'altro la riceve. Un numero da solo è in millimetri; vanno bene anche `1.2 m`, `97 cm` e `38 in`. Scrivi
le migliaia senza separatore: `1200`. In millimetri `1,200` e `1.200` si leggono in due modi, quindi il filo resta senza misura
e Verifica lo segnala.

- Verso uno **splice** è la lunghezza di quel tratto, dal pin allo splice.
- È la sola lunghezza usata in distinta fili, CSV, cartella Excel, cavi e finestra del bus CAN. Un filo che non ce l'ha, o che
  ha un testo come `TBD`, lì non ha misura.
- Le **lunghezze dei rami** servono al disegno e alla sua scala. Per ora nessun filo è tagliato a quelle.
- **Verifica** avvisa se i due capi non concordano, se non concordano i fili di un cavo, e se il testo non è una lunghezza.
  Avvisa anche di una lunghezza scritta per un filo che attraversa connettori accoppiati: sono due fili, quindi non viene usata,
  e ogni lato ha bisogno di un filo suo. Quella scritta da un lato non passa all'altro.
- Modificare un'altra cella o **Riallinea i collegamenti fra le tabelle** non sceglie mai fra due capi che non concordano: scrivi
  la lunghezza a uno dei due. Se a un filo così scrivi un altro pin o un'altra cavità, sono tolte tutte e due.
- Viene **tolta** quando il filo va a un altro connettore, è scollegato, è tagliato da uno splice o unito a un altro pin con uno
  splice, o quando la sua tabella passa a un altro connettore. Un messaggio lo dice quando sposti un filo, ricolleghi la sua rete,
  colleghi la sua tabella o sostituisci un testo. Se va a un altro pin dello stesso connettore resta. Trova e sostituisci segue la stessa regola, e un
  connettore incollato non ha lunghezze. Eliminando uno splice messo su un filo o sul bus CAN i due tratti si sommano, se si
  conoscono entrambi.
- **Importare un CSV** tiene le lunghezze che contiene, e toglie quella all'altro capo di ogni filo che manda altrove o che non ha
  più. Eliminare o rinominare la colonna della cavità, Verso o PIN toglie le lunghezze non più sicure. Un messaggio lo dice. Senza
  la colonna Lunghezza una tabella non dice nulla, e vale la lunghezza all'altro capo.
- **Eliminare** un connettore o una tabella toglie le lunghezze che per questo non sono più sicure, ed eliminare uno splice quelle
  misurate fino a lì. Un messaggio lo dice quando il filo c'è ancora.
- Una **distinta fili sul foglio** tiene le lunghezze che aveva quando è stata inserita. La Verifica avvisa quando non sono più
  quelle a cui si tagliano i fili: inseriscila di nuovo per aggiornarla.

**Lunghezze nelle Note.** Passano da sole alla nuova colonna la prima volta che si apre il disegno, una volta sola, e un
messaggio dice quante. Restano nelle Note, contate nel messaggio, da scrivere a mano:

- quelle dei fili verso uno splice, che erano di tutto il percorso
- quelle su cui i due capi non concordano, nelle Note o nella Lunghezza
- quelle che non sono chiaramente la lunghezza di un filo, come `~990`, `1,200`, un numero sotto 10, una riga senza cavità,
  un filo attraverso una coppia accoppiata o un connettore con lo stesso nome di un altro

L'apertura sposta le tabelle per far posto alla colonna e dice quante stanno ancora su qualcosa. Il file viene scritto solo alla
prima modifica o al salvataggio. Un disegno senza lunghezze nelle Note riceve la colonna da **Inserisci → Colonna Lunghezza in ogni tabella cavità**.

### Cartella Excel

**File → Cartella Excel** esporta tutto il cablaggio in un solo file `.xlsx`:

- **Disegno**: il cartiglio e un'immagine del disegno con tutte le tabelle dei pin aperte, qualunque sia aperta sul foglio.
- **Connettori**: ogni connettore con tipo, codice, pin usati e dove va. Clicca un nome per andare al suo foglio.
- **Tutte le tabelle**: ogni connettore su un solo foglio, uno sotto l'altro, con la sua immagine a fianco.
- **Distinta fili** e **Giunzioni**, con i fili che si incontrano in ciascuna.
- **Un foglio per ogni connettore**, con la sua immagine dal lato fili e la tabella dei pin, colori dei fili compresi.

Le lunghezze sono in millimetri, al posto della sezione, che va in fondo. Sono quelle di
[Lunghezze dei fili](#lunghezze-dei-fili). Tabelle dei pin, immagine e distinta danno a un filo la stessa lunghezza, al decimo
di millimetro. Una vuota non è nota, o i due capi non concordano. Un testo come `TBD` resta nella tabella dei pin.

La cartella è una copia: modificarla non cambia il disegno.

### Disegno in scala

**In scala** nella barra disegna ogni ramo lungo quanto dice la sua misura. La prima volta sceglie una scala che
lascia il disegno più o meno della sua grandezza. Nel pannello Scala imposti quanti millimetri vale un quadretto.

- **Scrivi una lunghezza** e il ramo si adegua. Mantiene la direzione, e ciò che sta oltre si sposta con lui,
  tabelle comprese.
- **Trascina un nodo** e il ramo ruota senza allungarsi. La parte più grande del disegno resta ferma.
- **(n.i.s.)**, non in scala, segna un ramo senza lunghezza, uno troppo corto da vedere, o uno in un anello che le
  misure non chiudono. Anche la verifica segnala gli anelli.
- Una **barra di scala** compare sul foglio, nelle esportazioni e nelle stampe. La stampa adatta comunque il
  disegno a una pagina: misura con la barra, non in 1:1.
- La scala non cambia mai le lunghezze né le misure di taglio. Se una tabella finisce sul fascio, spostala.
  _Separa gli oggetti sovrapposti_ nel menù del tasto destro allontana solo le tabelle fra loro.

## Plugin

Un plugin è un modulo ES che esporta un oggetto con `activate(api)`. Niente da compilare: lo scrivi, lo
installi, funziona.

```js
export default {
  id: "acme.esempio",
  name: "Esempio",
  version: "1.0.0",
  activate(api) {
    api.i18n.add("it", { "plugin.acme.esempio.ciao": "Saluta" });
    api.commands.register({
      id: "acme.esempio.ciao",
      titleKey: "plugin.acme.esempio.ciao",
      run: () => api.ui.toast("Ciao!"),
    });
  },
};
```

Ne trovi due di esempio in `public/plugins/`: il metraggio dei rami raggruppato per copertura e un simbolo
di connettore tondo DIN con le relative sigle colore.

> **Nota.** I plugin girano con gli stessi permessi della pagina. Quelli esterni vengono caricati solo da
> `https:`. Vedi [SECURITY.md](SECURITY.md).

API completa: **[docs/PLUGINS.md](docs/PLUGINS.md)**

Plugin della comunità e un modello da cui partire: **[harness-designer-plugins](https://github.com/0xDevDav/harness-designer-plugins)**

## Pubblicazione

Carica il contenuto di `dist/` su qualunque hosting. `base: "./"` fa sì che funzioni sia in root del
dominio sia in una sottocartella, senza configurare nulla.

Con la build a file unico, `dist-standalone/index.html` è l'intero programma: lo passi su una chiavetta e
si apre con un doppio clic.

Passo per passo: **[docs/DEPLOY.md](docs/DEPLOY.md)**

## Struttura del progetto

```
harness-designer/
├── src/
│   ├── main.ts           # avvio: servizi, contesto, ascoltatori
│   ├── app/context.ts    # i contratti dei servizi, da leggere per primo
│   ├── core/             # logica pura, senza DOM: è ciò che i test coprono
│   ├── render/           # disegno SVG
│   ├── ui/               # interfaccia: barra, menù, pannelli, modifica sul posto
│   ├── io/               # archiviazione, file, esportazioni
│   ├── plugins/          # API pubblica e host
│   ├── collab/           # modifica insieme: modifiche e regole
│   ├── hosted/           # modifica insieme: connessione e schermate
│   └── i18n/             # dizionari
├── public/plugins/       # plugin di esempio, caricati a runtime
├── server/               # modifica insieme: il server, facoltativo
├── deploy/               # modifica insieme: installare il server
├── tests/                # Vitest sul core
└── docs/                 # architettura, pubblicazione, API dei plugin
```

Scelte di progetto e motivazioni: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

## Licenza

MIT: vedi **[LICENSE](LICENSE)**.

Per contribuire: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Crediti

Le icone dell'interfaccia vengono da [Bootstrap Icons](https://icons.getbootstrap.com/) (licenza MIT). I
tracciati sono incorporati nel codice: nessun file viene scaricato dalla rete, così il programma funziona
offline e come file unico.
