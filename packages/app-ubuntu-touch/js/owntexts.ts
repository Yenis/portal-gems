// What only this app says, under `touch`; the rest is packages/core/src/i18n.
// A language that lacks one of the English texts fails the type check.

const en = {
  chooseButton: 'Choose files and folders',
  chooseTitle: 'What to send',
  sendTo: 'Send to {{name}}',
  devicesUnreadable:
    'The list of paired devices cannot be read, so it is left as it is: {{reason}}',
  folderTitle: 'Where to save',
  home: 'Home',
  byName: 'By name',
  byNewest: 'Newest first',
  empty: 'There is nothing here.',
  noFolders: 'There are no folders here.',
  unreadable: 'This folder cannot be read.',
  readOnly: 'PortalGems cannot save anything here.',
  up: 'Up to {{name}}',
  clear: 'Clear',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select all',
  saveHere: 'Save here',
  newFolder: 'New folder',
  newFolderName: 'Name of the folder',
  newFolderFailed: 'The folder could not be made: {{reason}}',
  cannotSave: 'Nothing can be saved in the download folder. Choose another one in Settings.',
  runTitle: 'Keep running in the background',
  runOff:
    'Off. The system pauses the app right after you leave it: a transfer waits until you come back, and a chat is closed until then.',
  runOn:
    'On. Transfers go on while you use another app, and a chat stays open until an hour has passed without a message. It uses more battery.',
  runHint:
    'Keep PortalGems open until the transfer is done. To use other apps meanwhile, switch on "Keep running in the background" in Settings.',
};

const de: typeof en = {
  chooseButton: 'Dateien und Ordner auswählen',
  chooseTitle: 'Was gesendet wird',
  sendTo: 'An {{name}} senden',
  devicesUnreadable:
    'Die Liste der gekoppelten Geräte kann nicht gelesen werden und bleibt deshalb unverändert: {{reason}}',
  folderTitle: 'Speicherort',
  home: 'Persönlicher Ordner',
  byName: 'Nach Name',
  byNewest: 'Neueste zuerst',
  empty: 'Hier ist nichts.',
  noFolders: 'Hier sind keine Ordner.',
  unreadable: 'Dieser Ordner kann nicht gelesen werden.',
  readOnly: 'PortalGems kann hier nichts speichern.',
  up: 'Zurück zu {{name}}',
  clear: 'Aufheben',
  cut: 'Ausschneiden',
  copy: 'Kopieren',
  paste: 'Einfügen',
  selectAll: 'Alles auswählen',
  saveHere: 'Hier speichern',
  newFolder: 'Neuer Ordner',
  newFolderName: 'Name des Ordners',
  newFolderFailed: 'Der Ordner konnte nicht erstellt werden: {{reason}}',
  cannotSave:
    'Im Download-Ordner kann nichts gespeichert werden. Wähle in den Einstellungen einen anderen.',
  runTitle: 'Im Hintergrund weiterlaufen',
  runOff:
    'Aus. Das System hält die App gleich nach dem Verlassen an: Eine Übertragung wartet, bis du zurückkommst, und ein Chat ist so lange geschlossen.',
  runOn:
    'An. Übertragungen laufen weiter, während du eine andere App benutzt, und ein Chat bleibt offen, bis eine Stunde lang keine Nachricht kommt. Das verbraucht mehr Akku.',
  runHint:
    'Lass PortalGems offen, bis die Übertragung fertig ist. Um währenddessen andere Apps zu benutzen, schalte in den Einstellungen "Im Hintergrund weiterlaufen" ein.',
};

const bs: typeof en = {
  chooseButton: 'Izaberi datoteke i foldere',
  chooseTitle: 'Šta poslati',
  sendTo: 'Pošalji na {{name}}',
  devicesUnreadable:
    'Lista uparenih uređaja se ne može pročitati, pa ostaje kakva jeste: {{reason}}',
  folderTitle: 'Gdje sačuvati',
  home: 'Početni folder',
  byName: 'Po imenu',
  byNewest: 'Prvo najnovije',
  empty: 'Ovdje nema ničega.',
  noFolders: 'Ovdje nema foldera.',
  unreadable: 'Ovaj folder se ne može pročitati.',
  readOnly: 'PortalGems ovdje ne može ništa sačuvati.',
  up: 'Nazad na {{name}}',
  clear: 'Poništi',
  cut: 'Izreži',
  copy: 'Kopiraj',
  paste: 'Zalijepi',
  selectAll: 'Izaberi sve',
  saveHere: 'Sačuvaj ovdje',
  newFolder: 'Novi folder',
  newFolderName: 'Ime foldera',
  newFolderFailed: 'Folder se ne može napraviti: {{reason}}',
  cannotSave:
    'U folder za preuzimanja se ne može ništa sačuvati. Izaberi drugi u postavkama.',
  runTitle: 'Nastavi raditi u pozadini',
  runOff:
    'Isključeno. Sistem pauzira aplikaciju čim je napustiš: prijenos čeka dok se ne vratiš, a chat je dotle zatvoren.',
  runOn:
    'Uključeno. Prijenosi se nastavljaju dok koristiš drugu aplikaciju, a chat ostaje otvoren dok ne prođe sat vremena bez poruke. Troši više baterije.',
  runHint:
    'Drži PortalGems otvorenim dok se prijenos ne završi. Da u međuvremenu koristiš druge aplikacije, uključi "Nastavi raditi u pozadini" u postavkama.',
};

const ru: typeof en = {
  chooseButton: 'Выбрать файлы и папки',
  chooseTitle: 'Что отправить',
  sendTo: 'Отправка на {{name}}',
  devicesUnreadable:
    'Список сопряжённых устройств не читается, поэтому он оставлен без изменений: {{reason}}',
  folderTitle: 'Куда сохранять',
  home: 'Домашняя папка',
  byName: 'По имени',
  byNewest: 'Сначала новые',
  empty: 'Здесь ничего нет.',
  noFolders: 'Здесь нет папок.',
  unreadable: 'Эту папку не удаётся прочитать.',
  readOnly: 'PortalGems не может ничего сохранить здесь.',
  up: 'Назад в {{name}}',
  clear: 'Сбросить',
  cut: 'Вырезать',
  copy: 'Копировать',
  paste: 'Вставить',
  selectAll: 'Выбрать все',
  saveHere: 'Сохранять здесь',
  newFolder: 'Новая папка',
  newFolderName: 'Имя папки',
  newFolderFailed: 'Не удалось создать папку: {{reason}}',
  cannotSave:
    'В папку загрузок ничего нельзя сохранить. Выберите другую в настройках.',
  runTitle: 'Работать в фоне',
  runOff:
    'Выкл. Система приостанавливает приложение сразу после выхода из него: передача ждёт вашего возвращения, а чат до тех пор закрыт.',
  runOn:
    'Вкл. Передачи продолжаются, пока вы пользуетесь другим приложением, а чат остаётся открытым, пока не пройдёт час без сообщений. Батарея расходуется быстрее.',
  runHint:
    'Не закрывайте PortalGems до конца передачи. Чтобы тем временем пользоваться другими приложениями, включите в настройках "Работать в фоне".',
};

const fr: typeof en = {
  chooseButton: 'Choisir des fichiers et des dossiers',
  chooseTitle: 'Quoi envoyer',
  sendTo: 'Envoyer à {{name}}',
  devicesUnreadable:
    'La liste des appareils associés est illisible et reste donc telle quelle : {{reason}}',
  folderTitle: 'Où enregistrer',
  home: 'Dossier personnel',
  byName: 'Par nom',
  byNewest: 'Plus récents',
  empty: 'Il n’y a rien ici.',
  noFolders: 'Il n’y a pas de dossier ici.',
  unreadable: 'Ce dossier ne peut pas être lu.',
  readOnly: 'PortalGems ne peut rien enregistrer ici.',
  up: 'Revenir à {{name}}',
  clear: 'Effacer',
  cut: 'Couper',
  copy: 'Copier',
  paste: 'Coller',
  selectAll: 'Tout sélectionner',
  saveHere: 'Enregistrer ici',
  newFolder: 'Nouveau dossier',
  newFolderName: 'Nom du dossier',
  newFolderFailed: 'Le dossier n’a pas pu être créé : {{reason}}',
  cannotSave:
    'Rien ne peut être enregistré dans le dossier de téléchargement. Choisissez-en un autre dans les paramètres.',
  runTitle: 'Continuer en arrière-plan',
  runOff:
    'Désactivé. Le système met l’application en pause dès que vous la quittez : un transfert attend votre retour, et un chat est fermé d’ici là.',
  runOn:
    'Activé. Les transferts continuent pendant que vous utilisez une autre application, et un chat reste ouvert jusqu’à ce qu’une heure se soit écoulée sans message. Consomme plus de batterie.',
  runHint:
    'Gardez PortalGems ouvert jusqu’à la fin du transfert. Pour utiliser d’autres applications entre-temps, activez « Continuer en arrière-plan » dans les paramètres.',
};

const es: typeof en = {
  chooseButton: 'Elegir archivos y carpetas',
  chooseTitle: 'Qué enviar',
  sendTo: 'Enviar a {{name}}',
  devicesUnreadable:
    'No se puede leer la lista de dispositivos emparejados, así que se deja como está: {{reason}}',
  folderTitle: 'Dónde guardar',
  home: 'Carpeta personal',
  byName: 'Por nombre',
  byNewest: 'Más recientes',
  empty: 'Aquí no hay nada.',
  noFolders: 'Aquí no hay carpetas.',
  unreadable: 'Esta carpeta no se puede leer.',
  readOnly: 'PortalGems no puede guardar nada aquí.',
  up: 'Volver a {{name}}',
  clear: 'Quitar',
  cut: 'Cortar',
  copy: 'Copiar',
  paste: 'Pegar',
  selectAll: 'Seleccionar todo',
  saveHere: 'Guardar aquí',
  newFolder: 'Carpeta nueva',
  newFolderName: 'Nombre de la carpeta',
  newFolderFailed: 'No se pudo crear la carpeta: {{reason}}',
  cannotSave:
    'No se puede guardar nada en la carpeta de descargas. Elige otra en Ajustes.',
  runTitle: 'Seguir en segundo plano',
  runOff:
    'Desactivado. El sistema pausa la aplicación en cuanto sales de ella: la transferencia espera hasta que vuelvas, y el chat se cierra mientras tanto.',
  runOn:
    'Activado. Las transferencias siguen mientras usas otra aplicación, y el chat sigue abierto hasta que pasa una hora sin mensajes. Gasta más batería.',
  runHint:
    'Deja PortalGems abierto hasta que termine la transferencia. Para usar otras aplicaciones mientras tanto, activa "Seguir en segundo plano" en Ajustes.',
};

export const OWN_TEXTS: Record<string, typeof en> = { en, de, bs, ru, fr, es };

/** Who closes apps on this phone, where the shared text says "Android". */
export const SYSTEM: Record<string, string> = {
  en: 'The system',
  de: 'Das System',
  bs: 'Sistem',
  ru: 'Система',
  fr: 'Le système',
  es: 'El sistema',
};

/**
 * Sentences of the shared texts that are not true of this app, and what it
 * says there: [theirs, its own] in each language. js/build.mjs stops if a
 * shared text does not have its sentence any more.
 */
export const REWORDED: { keys: string[]; in: Record<string, [string, string]> }[] = [
  {
    // No notification, and what happens on leaving is up to "Keep running".
    keys: ['explainChat.openBody', 'guide.chatBody'],
    in: {
      en: [
        'On a phone, the chat stays open when the screen goes off or you switch to another app, until an hour has passed without a message. A notification shows that it is open.',
        'On this phone the chat closes when you leave the app or the screen goes off, and opens again when you come back. If "Keep running in the background" is switched on in Settings, it stays open until an hour has passed without a message.',
      ],
      de: [
        'Auf dem Handy bleibt der Chat offen, wenn der Bildschirm ausgeht oder du zu einer anderen App wechselst, bis eine Stunde lang keine Nachricht kommt. Eine Benachrichtigung zeigt, dass er offen ist.',
        'Auf diesem Handy schließt sich der Chat, wenn du die App verlässt oder der Bildschirm ausgeht, und öffnet sich wieder, wenn du zurückkommst. Ist in den Einstellungen "Im Hintergrund weiterlaufen" eingeschaltet, bleibt er offen, bis eine Stunde lang keine Nachricht kommt.',
      ],
      bs: [
        'Na telefonu chat ostaje otvoren i kada se ekran ugasi ili pređeš u drugu aplikaciju, sve dok ne prođe sat vremena bez poruke. Obavještenje pokazuje da je otvoren.',
        'Na ovom telefonu chat se zatvara kada napustiš aplikaciju ili se ekran ugasi, a ponovo se otvara kada se vratiš. Ako je u postavkama uključeno "Nastavi raditi u pozadini", ostaje otvoren dok ne prođe sat vremena bez poruke.',
      ],
      ru: [
        'На телефоне чат остаётся открытым, когда экран гаснет или вы переходите в другое приложение, пока не пройдёт час без сообщений. О том, что он открыт, напоминает уведомление.',
        'На этом телефоне чат закрывается, когда вы выходите из приложения или гаснет экран, и открывается снова, когда вы возвращаетесь. Если в настройках включено "Работать в фоне", он остаётся открытым, пока не пройдёт час без сообщений.',
      ],
      fr: [
        "Sur un téléphone, le chat reste ouvert quand l'écran s'éteint ou que vous passez à une autre application, jusqu'à ce qu'une heure se soit écoulée sans message. Une notification indique qu'il est ouvert.",
        "Sur ce téléphone, le chat se ferme quand vous quittez l'application ou que l'écran s'éteint, et se rouvre à votre retour. Si « Continuer en arrière-plan » est activé dans les paramètres, il reste ouvert jusqu'à ce qu'une heure se soit écoulée sans message.",
      ],
      es: [
        'En un teléfono, el chat sigue abierto cuando la pantalla se apaga o cambias a otra aplicación, hasta que pasa una hora sin mensajes. Una notificación indica que está abierto.',
        'En este teléfono, el chat se cierra cuando sales de la aplicación o se apaga la pantalla, y se abre de nuevo cuando vuelves. Si en Ajustes está activado "Seguir en segundo plano", sigue abierto hasta que pasa una hora sin mensajes.',
      ],
    },
  },
  {
    // Files and folders are chosen in the same place.
    keys: ['guide.multiBody'],
    in: {
      en: [
        'Choose several files in the picker and they are sent together, as one transfer.',
        'Choose several files and folders, from one place or from many, and they are sent together, as one transfer.',
      ],
      de: [
        'Wähle in der Auswahl mehrere Dateien, und sie werden zusammen gesendet, als eine Übertragung.',
        'Wähle mehrere Dateien und Ordner aus, von einem Ort oder von vielen, und sie werden zusammen gesendet, als eine Übertragung.',
      ],
      bs: [
        'Odaberi više datoteka u biraču i one se šalju zajedno, kao jedan prijenos.',
        'Odaberi više datoteka i foldera, s jednog mjesta ili s više njih, i šalju se zajedno, kao jedan prijenos.',
      ],
      ru: [
        'Выберите несколько файлов - они отправятся вместе, одной передачей.',
        'Выберите несколько файлов и папок, из одного места или из разных, - они отправятся вместе, одной передачей.',
      ],
      fr: [
        'Choisissez plusieurs fichiers dans le sélecteur : ils sont envoyés ensemble, en un seul transfert.',
        "Choisissez plusieurs fichiers et dossiers, d'un seul endroit ou de plusieurs : ils sont envoyés ensemble, en un seul transfert.",
      ],
      es: [
        'Elige varios archivos en el selector y se envían juntos, en una sola transferencia.',
        'Elige varios archivos y carpetas, de un solo sitio o de varios, y se envían juntos, en una sola transferencia.',
      ],
    },
  },
  {
    // It shows QR codes and cannot scan them.
    keys: ['guide.pairBody'],
    in: {
      en: [
        'Show a QR code on one and scan it with the other, or use a pairing code when there is no camera.',
        'This phone shows a QR code for the other device to scan; it cannot scan one itself. If the other device has no camera, use a pairing code: either of the two can show it.',
      ],
      de: [
        'Zeige auf einem Gerät einen QR-Code und scanne ihn mit dem anderen, oder nutze einen Kopplungscode, wenn keine Kamera vorhanden ist.',
        'Dieses Handy zeigt einen QR-Code, den das andere Gerät scannt; selbst scannen kann es keinen. Hat das andere Gerät keine Kamera, nutze einen Kopplungscode: Jedes der beiden kann ihn anzeigen.',
      ],
      bs: [
        'Prikaži QR kod na jednom i skeniraj ga drugim, ili koristi kod za uparivanje kad nema kamere.',
        'Ovaj telefon prikazuje QR kod koji drugi uređaj skenira; sam ne može skenirati. Ako drugi uređaj nema kameru, koristi kod za uparivanje: može ga prikazati bilo koji od dva uređaja.',
      ],
      ru: [
        'Покажите QR-код на одном и отсканируйте другим, либо используйте код связывания, если камеры нет.',
        'Этот телефон показывает QR-код, а другое устройство его сканирует; сам он сканировать не умеет. Если у другого устройства нет камеры, используйте код связывания: показать его может любое из двух.',
      ],
      fr: [
        "Affichez un code QR sur l'un et scannez-le avec l'autre, ou utilisez un code d'association s'il n'y a pas de caméra.",
        "Ce téléphone affiche un code QR que l'autre appareil scanne ; il ne peut pas en scanner lui-même. Si l'autre appareil n'a pas de caméra, utilisez un code d'association : l'un ou l'autre peut l'afficher.",
      ],
      es: [
        'Muestra un código QR en uno y escanéalo con el otro, o usa un código de emparejamiento si no hay cámara.',
        'Este teléfono muestra un código QR para que el otro dispositivo lo escanee; él mismo no puede escanear. Si el otro dispositivo no tiene cámara, usa un código de emparejamiento: puede mostrarlo cualquiera de los dos.',
      ],
    },
  },
  {
    // Folders are behind "Send", not in the row below.
    keys: ['guide.devicesBody'],
    in: {
      en: [
        "Tap the device's name for more - send a folder, send a message, rename it or remove it.",
        "Send is for files and folders. Tap the device's name for more - send a message, rename it or remove it.",
      ],
      de: [
        'Tippe auf den Gerätenamen für mehr - Ordner senden, Nachricht senden, umbenennen oder entfernen.',
        'Senden ist für Dateien und Ordner. Tippe auf den Gerätenamen für mehr - Nachricht senden, umbenennen oder entfernen.',
      ],
      bs: [
        'Dodirni ime uređaja za više - pošalji folder, pošalji poruku, preimenuj ga ili ukloni.',
        'Pošalji je za datoteke i foldere. Dodirni ime uređaja za više - pošalji poruku, preimenuj ga ili ukloni.',
      ],
      ru: [
        'Нажмите на имя устройства, чтобы увидеть больше: отправить папку, отправить сообщение, переименовать или удалить.',
        'Кнопка «Отправить» - для файлов и папок. Нажмите на имя устройства, чтобы увидеть больше: отправить сообщение, переименовать или удалить.',
      ],
      fr: [
        "Appuyez sur le nom de l'appareil pour en voir plus - envoyer un dossier, envoyer un message, le renommer ou le retirer.",
        "Envoyer sert aux fichiers et aux dossiers. Appuyez sur le nom de l'appareil pour en voir plus - envoyer un message, le renommer ou le retirer.",
      ],
      es: [
        'Pulsa el nombre del dispositivo para ver más: enviar una carpeta, enviar un mensaje, cambiarle el nombre o quitarlo.',
        'Enviar sirve para archivos y carpetas. Pulsa el nombre del dispositivo para ver más: enviar un mensaje, cambiarle el nombre o quitarlo.',
      ],
    },
  },
  {
    // Android's app takes files only.
    keys: ['guide.shareBody'],
    in: {
      en: [
        'Several files shared together go as one transfer.',
        'Several files shared together go as one transfer. A link or a text can be shared too, and goes as a message.',
      ],
      de: [
        'Mehrere zusammen geteilte Dateien gehen als eine Übertragung.',
        'Mehrere zusammen geteilte Dateien gehen als eine Übertragung. Auch ein Link oder ein Text lässt sich teilen; er geht als Nachricht.',
      ],
      bs: [
        'Više datoteka podijeljenih zajedno ide kao jedan prijenos.',
        'Više datoteka podijeljenih zajedno ide kao jedan prijenos. Možeš podijeliti i link ili tekst; on ide kao poruka.',
      ],
      ru: [
        'Несколько файлов, отправленных вместе, идут одной передачей.',
        'Несколько файлов, отправленных вместе, идут одной передачей. Поделиться можно и ссылкой или текстом - они уйдут сообщением.',
      ],
      fr: [
        'Plusieurs fichiers partagés ensemble partent en un seul transfert.',
        'Plusieurs fichiers partagés ensemble partent en un seul transfert. Un lien ou un texte peut aussi être partagé ; il part comme un message.',
      ],
      es: [
        'Varios archivos compartidos juntos van en una sola transferencia.',
        'Varios archivos compartidos juntos van en una sola transferencia. También se puede compartir un enlace o un texto, que va como mensaje.',
      ],
    },
  },
  {
    // No notifications, and the switch the others do not have.
    keys: ['guide.settingsBody'],
    in: {
      en: [
        'PortalGems tells you with a notification when a transfer finishes or fails, and when a folder is packed and ready to send, while it is in the background; you can turn that off there too.',
        'The system pauses PortalGems when you leave it, and a transfer waits until you come back. Switch on "Keep running in the background" there to use other apps meanwhile.',
      ],
      de: [
        'PortalGems meldet per Benachrichtigung, wenn eine Übertragung im Hintergrund fertig wird oder fehlschlägt und wenn ein Ordner gepackt und bereit zum Senden ist; auch das lässt sich dort abschalten.',
        'Das System hält PortalGems an, wenn du es verlässt, und eine Übertragung wartet, bis du zurückkommst. Schalte dort "Im Hintergrund weiterlaufen" ein, um währenddessen andere Apps zu benutzen.',
      ],
      bs: [
        'PortalGems te obavijesti kada se prijenos završi ili ne uspije, i kada je folder spakovan i spreman za slanje, dok je u pozadini; i to možeš tamo isključiti.',
        'Sistem pauzira PortalGems kada ga napustiš, a prijenos čeka dok se ne vratiš. Uključi tamo "Nastavi raditi u pozadini" da u međuvremenu koristiš druge aplikacije.',
      ],
      ru: [
        'PortalGems сообщает уведомлением, когда передача завершается или не удаётся в фоне, а также когда папка упакована и готова к отправке; это тоже можно отключить там.',
        'Когда вы выходите из PortalGems, система его приостанавливает, и передача ждёт вашего возвращения. Включите там "Работать в фоне", чтобы тем временем пользоваться другими приложениями.',
      ],
      fr: [
        'PortalGems vous prévient par une notification quand un transfert se termine ou échoue en arrière-plan, et quand un dossier est prêt à envoyer ; vous pouvez aussi la désactiver ici.',
        "Le système met PortalGems en pause quand vous le quittez, et un transfert attend votre retour. Activez-y « Continuer en arrière-plan » pour utiliser d'autres applications entre-temps.",
      ],
      es: [
        'PortalGems te avisa con una notificación cuando una transferencia termina o falla en segundo plano, y cuando una carpeta está empaquetada y lista para enviar; también puedes desactivarlo allí.',
        'El sistema pausa PortalGems cuando sales de él, y una transferencia espera hasta que vuelvas. Activa allí "Seguir en segundo plano" para usar otras aplicaciones mientras tanto.',
      ],
    },
  },
  {
    // There is no keystore for apps here (src/host.cpp, writePrivate).
    keys: ['explain.pairingBody'],
    in: {
      en: [
        "and store it in your device's protected storage.",
        'and each stores it. On this phone it is in a file that is not encrypted: ordinary apps cannot read it, but one with full access to the phone can, and so can anyone who has the phone unlocked.',
      ],
      de: [
        'und legen es im geschützten Speicher deines Geräts ab.',
        'und jedes speichert es. Auf diesem Handy liegt es in einer unverschlüsselten Datei: Gewöhnliche Apps können sie nicht lesen, eine mit vollem Zugriff auf das Handy aber schon, und ebenso jeder, der das entsperrte Handy hat.',
      ],
      bs: [
        'i spreme je u zaštićenu pohranu uređaja.',
        'i svaki je sačuva. Na ovom telefonu je u datoteci koja nije šifrirana: obične aplikacije je ne mogu pročitati, ali aplikacija s punim pristupom telefonu može, kao i svako ko ima otključan telefon.',
      ],
      ru: [
        'и сохраняют его в защищённом хранилище устройства.',
        'и каждое его сохраняет. На этом телефоне он лежит в незашифрованном файле: обычные приложения прочитать его не могут, но приложение с полным доступом к телефону может, как и любой, у кого в руках разблокированный телефон.',
      ],
      fr: [
        'et le conservent dans le stockage protégé de votre appareil.',
        "et chacun le conserve. Sur ce téléphone, il se trouve dans un fichier non chiffré : les applications ordinaires ne peuvent pas le lire, mais une application ayant un accès complet au téléphone le peut, comme toute personne qui a le téléphone déverrouillé.",
      ],
      es: [
        'y lo guardan en el almacenamiento protegido de tu dispositivo.',
        'y cada uno lo guarda. En este teléfono está en un archivo sin cifrar: las aplicaciones normales no pueden leerlo, pero una con acceso completo al teléfono sí, igual que cualquiera que tenga el teléfono desbloqueado.',
      ],
    },
  },
];
