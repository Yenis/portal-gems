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

/** Shared texts that are not true of this app, by their key. */
export const INSTEAD: Record<string, Record<string, string> | undefined> = {
  // No notification, and what happens on leaving is up to "Keep running".
  'explainChat.openBody': {
    en: 'Chat works while both of you have it open. There is no inbox on a server somewhere holding messages for later. If the other device is not in the chat, your message waits for two minutes and then tells you it was not delivered. On this phone the chat closes when you leave the app or the screen goes off, and opens again when you come back. If "Keep running in the background" is switched on in Settings, it stays open until an hour has passed without a message.',
    de: 'Der Chat funktioniert, solange ihr ihn beide geöffnet habt. Es gibt kein Postfach auf einem Server, das Nachrichten für später aufhebt. Ist das andere Gerät nicht im Chat, wartet deine Nachricht zwei Minuten, dann erfährst du, dass sie nicht zugestellt wurde. Auf diesem Handy schließt sich der Chat, wenn du die App verlässt oder der Bildschirm ausgeht, und öffnet sich wieder, wenn du zurückkommst. Ist in den Einstellungen "Im Hintergrund weiterlaufen" eingeschaltet, bleibt er offen, bis eine Stunde lang keine Nachricht kommt.',
    bs: 'Chat radi dok ga oboje imate otvorenog. Ne postoji sanduče na nekom serveru koje čuva poruke za kasnije. Ako drugi uređaj nije u chatu, tvoja poruka čeka dvije minute, a zatim ti javi da nije isporučena. Na ovom telefonu chat se zatvara kada napustiš aplikaciju ili se ekran ugasi, a ponovo se otvara kada se vratiš. Ako je u postavkama uključeno "Nastavi raditi u pozadini", ostaje otvoren dok ne prođe sat vremena bez poruke.',
    ru: 'Чат работает, пока он открыт у вас обоих. Нет никакого почтового ящика на сервере, который хранил бы сообщения на потом. Если другого устройства в чате нет, сообщение ждёт две минуты, а затем вы узнаете, что оно не доставлено. На этом телефоне чат закрывается, когда вы выходите из приложения или гаснет экран, и открывается снова, когда вы возвращаетесь. Если в настройках включено "Работать в фоне", он остаётся открытым, пока не пройдёт час без сообщений.',
    fr: "Le chat fonctionne tant que vous l'avez tous les deux ouvert. Aucune boîte de réception sur un serveur ne garde les messages pour plus tard. Si l'autre appareil n'est pas dans le chat, votre message attend deux minutes, puis vous apprenez qu'il n'a pas été remis. Sur ce téléphone, le chat se ferme quand vous quittez l'application ou que l'écran s'éteint, et se rouvre à votre retour. Si « Continuer en arrière-plan » est activé dans les paramètres, il reste ouvert jusqu'à ce qu'une heure se soit écoulée sans message.",
    es: 'El chat funciona mientras ambos lo tengáis abierto. No hay ningún buzón en un servidor que guarde mensajes para más tarde. Si el otro dispositivo no está en el chat, tu mensaje espera dos minutos y luego te avisa de que no se entregó. En este teléfono, el chat se cierra cuando sales de la aplicación o se apaga la pantalla, y se abre de nuevo cuando vuelves. Si en Ajustes está activado "Seguir en segundo plano", sigue abierto hasta que pasa una hora sin mensajes.',
  },
};
