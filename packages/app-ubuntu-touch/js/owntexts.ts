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
    'Off. The system pauses the app a few seconds after you leave it, and a transfer waits until you come back.',
  runOn:
    'On. Transfers go on while you use another app. It uses more battery.',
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
    'Aus. Das System hält die App ein paar Sekunden nach dem Verlassen an, und eine Übertragung wartet, bis du zurückkommst.',
  runOn:
    'An. Übertragungen laufen weiter, während du eine andere App benutzt. Das verbraucht mehr Akku.',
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
    'Isključeno. Sistem pauzira aplikaciju nekoliko sekundi nakon što je napustiš, a prijenos čeka dok se ne vratiš.',
  runOn:
    'Uključeno. Prijenosi se nastavljaju dok koristiš drugu aplikaciju. Troši više baterije.',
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
    'Выкл. Система приостанавливает приложение через несколько секунд после выхода из него, и передача ждёт вашего возвращения.',
  runOn:
    'Вкл. Передачи продолжаются, пока вы пользуетесь другим приложением. Батарея расходуется быстрее.',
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
    'Désactivé. Le système met l’application en pause quelques secondes après que vous l’avez quittée, et un transfert attend votre retour.',
  runOn:
    'Activé. Les transferts continuent pendant que vous utilisez une autre application. Consomme plus de batterie.',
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
    'Desactivado. El sistema pausa la aplicación unos segundos después de que sales de ella, y la transferencia espera hasta que vuelvas.',
  runOn:
    'Activado. Las transferencias siguen mientras usas otra aplicación. Gasta más batería.',
  runHint:
    'Deja PortalGems abierto hasta que termine la transferencia. Para usar otras aplicaciones mientras tanto, activa "Seguir en segundo plano" en Ajustes.',
};

export const OWN_TEXTS: Record<string, typeof en> = { en, de, bs, ru, fr, es };
