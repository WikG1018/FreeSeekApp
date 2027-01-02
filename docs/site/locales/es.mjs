export default {
  lang: 'es',
  locale: 'es-ES',
  name: 'Español',
  app: 'FreeSeek',
  title: 'FreeSeek – Cliente de chat de código abierto para DeepSeek',
  headline: ['Retoma tu historia.', 'Dale voz a cada personaje.'],
  description:
    'Importa tus chats de DeepSeek y continúa con tu clave de API. FreeSeek funciona en Android, Windows y la web y permite narrar historias con MiMo o Gemini.',
  intro:
    '¿Dejaste una novela a medias? Trae la conversación a FreeSeek para recuperar los personajes y las pistas del último capítulo. Continúa con tu clave de API y elige una voz para el narrador y otra para cada protagonista.',
  demo: 'Demostración',
  guides: 'Guías',
  home: 'Inicio',
  skip: 'Ir al contenido',
  open: 'Abrir en la web',
  android: 'Para Android',
  windows: 'Para Windows',
  release: 'Versiones y sumas de verificación',
  price:
    'La aplicación es gratuita y de código abierto. Puedes leer chats sin una clave. El proveedor te cobra por usar su API.',
  label: 'Elige una función',
  demoTitle: 'Así funciona FreeSeek',
  zoom: 'Abre la captura para ampliarla.',
  guideHeading: '¿Qué quieres hacer?',
  instructions: 'Ver los pasos',
  handbook: 'Guía de uso',
  availability:
    'FreeSeek está disponible en 13 idiomas en Android, Windows y la web. Puedes usar el idioma del sistema o elegir otro en la aplicación.',
  manual: {
    custom:
      'Para un servicio compatible con OpenAI, abre {customPath}, introduce la dirección del proveedor, la clave y el ID del modelo, y pulsa {providerTestModel}. Si solo falla en la web, comprueba que el proveedor permita solicitudes del navegador desde este sitio.',
    computer:
      'En el ordenador, abre {desktopMemoryPath}. Las conexiones personalizadas nuevas tienen la memoria desactivada. Puedes dar permiso a cada una en {assistantMemoryDetails}. Inicia las tareas de Agent en el móvil. En el ordenador puedes ver el historial y los archivos importados.',
    iphone:
      'En un iPhone o iPad, abre la versión web en Safari y elige Añadir a pantalla de inicio en el menú Compartir. Usa el mismo acceso en adelante y exporta un ZIP antes de cambiar de navegador.',
    all: 'Otros idiomas',
    language:
      'En la web, abre {languagePath} y busca Español. Necesitas conexión la primera vez. Elige {languageSystem} para volver al idioma del dispositivo. Los mensajes guardados conservan su idioma. Si quieres respuestas en español, pídelo en el chat.',
    use: 'Buscar y organizar una conversación larga',
    search:
      'Escribe una frase en la barra lateral y selecciona la coincidencia para volver al mensaje. Para buscar imágenes, activa {search} y describe lo que buscas. También puedes recortar una foto y enviar solo esa parte. El buscador recibirá tu consulta o la imagen seleccionada.',
    compress:
      'Abre el menú del chat en la barra lateral y elige {compressTitle}. En {compressionRangeTitle} puedes conservar los intercambios más recientes o elegir un tramo para esta vez. El resumen consume cuota del modelo. El original sigue en el dispositivo. Si algún fragmento falla, FreeSeek lo conserva y continúa con el siguiente.',
    memory:
      'En {memoryPath} puedes revisar las preferencias guardadas, desactivar la organización automática y borrar recuerdos concretos. Los que guarden relación con la consulta pueden enviarse al modelo.',
    backupTitle: 'Antes de cambiar de dispositivo',
    backup:
      'En {exportPath}, guarda el ZIP en un lugar seguro fuera del dispositivo. En el nuevo, abre {importPath} y elige el ZIP sin descomprimirlo. Comprueba la última respuesta y los adjuntos antes de borrar la copia anterior. Vuelve a configurar la clave de API en el nuevo dispositivo.',
    web: 'En la web puedes sincronizar manualmente con un servidor WebDAV que permita el acceso desde el navegador. Para emparejar equipos en la red local, usa las aplicaciones de Android o Windows. El control de otras aplicaciones solo está disponible en Android.',
    photoTitle: 'Si falla la carga de una foto en el iPhone',
    photo:
      'El indicador 2/2 identifica la segunda versión de la respuesta. Si ves un aviso de cambios sin guardar, pulsa {sessionRecoverySave} y guarda el ZIP en Archivos antes de salir. Conserva los datos del sitio en Safari y el icono de inicio. Si el original no se puede leer, elígelo de nuevo con el botón +. Si el proveedor rechaza la carga, comprueba los permisos y los límites de archivos.',
    report:
      'Si el problema persiste, usa {diagnosis}. Indica la hora, la versión y los pasos para reproducir el fallo. Revisa el archivo antes de compartirlo y evita publicar claves, fotos o conversaciones.',
  },
  downloads: 'Descargar FreeSeek',
  next: 'Siguiente guía',
  fee: 'Costes y permisos',
  sample: 'Prueba este mensaje',
  scopeTitle: '¿Dónde se guardan mis chats?',
  scope:
    'Las conversaciones y los adjuntos se guardan en el dispositivo de forma predeterminada. Al enviar una pregunta, el proveedor recibe el contenido necesario. Puedes exportar un ZIP o activar la sincronización entre dispositivos.',
  billTitle: '¿Cuánto cuesta?',
  bill: 'Las cifras de FreeSeek son estimaciones. Generar texto y sintetizar voz pueden tener tarifas distintas. Consulta el precio del modelo de voz antes de escuchar un capítulo entero.',
  offer: 'Consultar las tarifas de MiMo',
  install:
    'Elige el APK para Android o el instalador x64 para Windows. La versión web requiere que el proveedor acepte conexiones desde el navegador.',
  disclaimer:
    'FreeSeek es un cliente independiente basado en chat-demo de DeepSeek. No está afiliado a DeepSeek.',
  scenes: {
    'import-deepseek': [
      'Buscar',
      'Recupera un capítulo con una palabra',
      'Busca «faro» en el panel lateral y abre la frase exacta. Para escribir otro final sin perder el primero, crea una rama a partir de una respuesta.',
      'Una búsqueda en el historial lleva al mensaje que contiene «faro»',
    ],
    'mimo-tts': [
      'Voces',
      'Distingue a Mina de Leo al escucharlos',
      'Conecta Xiaomi MiMo o Google Gemini. Prueba una voz para cada personaje y escucha la escena mientras se escribe.',
      'Lista de personajes con controles para probar cada voz',
    ],
    'mobile-agent': [
      'Agent',
      'Tres archivos para tu club de lectura',
      'Revisa el plan y encarga a Agent la invitación, el programa y la inscripción. Puedes abrir los archivos en el móvil antes de compartirlos.',
      'Los tres archivos de la reunión en el chat de Agent',
    ],
  },
  links: {
    deepseekPrice: 'Precios de DeepSeek',
    mimoKeys: 'Crear una clave de Xiaomi',
    mimoPrice: 'Tarifas de MiMo',
    deepseekKeys: 'Crear una clave de DeepSeek',
    usage: 'Consultar el consumo',
  },
  sampleChat: {
    story: 'La carta del faro',
    query: 'faro',
    question: 'Sigue desde que Mina abre la carta.',
    answer:
      'La puerta del faro estaba entreabierta. Mina le pasó la carta a Leo, que reconoció enseguida la letra de Sol.',
    book: 'Club de lectura',
    task: 'Prepara una invitación, un programa y una lista de inscripción.',
    complete: 'Los tres archivos están listos. Comprueba la hora y el lugar antes de compartirlos.',
    invite: 'Invitación',
    agenda: 'Programa',
    list: 'Inscripciones',
  },
  roles: ['Mina', 'Leo', 'Sol'],
  stories: {
    'import-deepseek': {
      title: 'Cómo seguir una conversación al alcanzar el límite de DeepSeek',
      lead: 'Exporta el historial de la aplicación oficial y sigue con una cuenta de API. Importar el chat no modifica el límite de la cuenta original.',
      alt: 'Opción para importar chats en la gestión de datos',
      steps: [
        [
          'Descarga el archivo original',
          'En la aplicación de DeepSeek, abre los ajustes de datos y solicita la exportación del historial. Guarda el ZIP sin descomprimirlo.',
        ],
        [
          'Abre el ZIP en FreeSeek',
          'Ve a «{data}» y selecciona el archivo. Si es grande, mantén abierta la aplicación durante la importación.',
        ],
        [
          'Comprueba los duplicados',
          'Dos chats con el mismo título pueden ser distintos. Si hay un conflicto, compara las fechas y elige qué versión conservar antes de combinar los datos.',
        ],
        [
          'Vuelve a la última escena',
          'Busca un personaje en el panel lateral y revisa la última respuesta. Valida la clave en «{api}». Vuelve a adjuntar cualquier original que falte en la exportación.',
        ],
      ],
      example:
        '¿Cuáles son las dos pistas sin resolver del capítulo anterior? Espera a que elija una antes de escribir la siguiente escena.',
      note: 'La importación y la lectura son locales. Al enviar un mensaje, el proveedor recibe el contexto pertinente y contabiliza el uso de su API.',
    },
    'mimo-tts': {
      title: 'Cómo escuchar una novela de DeepSeek con Xiaomi MiMo',
      lead: 'Empieza con una conversación breve entre dos personajes. Comprueba los nombres, las voces y la pronunciación en tu idioma antes de leer un capítulo entero.',
      alt: 'Voces de los personajes y opción de escuchar durante la escritura',
      steps: [
        [
          'Elige el modo de lectura',
          'En «{voice}», elige «{settingsRoleVoice}». Puedes seguir usando DeepSeek para escribir.',
        ],
        [
          'Conecta MiMo',
          'En «{providerSpeechTitle}», selecciona Xiaomi MiMo. Si creas una clave con el enlace inferior, elige la API de pago por uso. También puedes reutilizar una conexión.',
        ],
        [
          'Prueba una escena',
          'Escucha las muestras del narrador y del protagonista. Guarda los cambios, envía el ejemplo y pulsa «{ttsPlay}» en la respuesta.',
        ],
        [
          'Reúne los apodos',
          'En la lista de personajes de la parte superior del chat, añade el apodo como alias. Si una voz no encaja, cambia su descripción y vuelve a probarla.',
        ],
      ],
      example:
        'En un faro, Mina pregunta a Leo quién escribió la carta. Identifica a los hablantes, incluye dos frases de cada uno y una línea de narración.',
      note: 'El servicio de voz recibe el texto y las indicaciones de voz. Los idiomas dependen del modelo. La escritura y la síntesis pueden facturarse por separado.',
    },
    'sync-android-windows': {
      title: 'Cómo sincronizar los chats entre Android y Windows',
      lead: 'Abre «{sync}» en ambos dispositivos. Si solo quieres pasar los chats una vez, puedes usar un ZIP.',
      alt: 'Opciones de nube y red local para sincronizar dispositivos',
      steps: [
        [
          'En la misma red wifi',
          'Activa «{syncLanTitle}» en ambos equipos. Elige «{syncHost}» en uno y «{syncJoin}» en el otro. Escanea o pega el código y compara los números antes de aceptar.',
        ],
        [
          'En redes distintas',
          'En «{syncCloudTitle}», indica la dirección HTTPS de WebDAV, la cuenta y la contraseña de aplicación. Un enlace compartido o el panel del NAS no sirve como dirección WebDAV.',
        ],
        [
          'Crea otra contraseña para cifrar la copia',
          'Usa al menos 10 caracteres y la misma contraseña de sincronización en ambos equipos. Si la pierdes, no podrás descifrar la copia guardada.',
        ],
        [
          'Verifica la última respuesta',
          'Para la nube, pulsa «{syncNow}» en un equipo y después en el otro. Comprueba los adjuntos. La sincronización automática requiere una primera transferencia correcta. En la red local, ambos equipos deben confiar entre sí.',
        ],
      ],
      note: 'La sincronización es opcional. Si editas el mismo chat en ambos sitios, se conservan las dos versiones. Borrar en uno no borra en el otro. Configura las claves por separado. La nube puede tener costes.',
    },
    'deepseek-api-key': {
      title: 'Cómo configurar la clave de API de DeepSeek en FreeSeek',
      lead: 'Si solo vas a leer los chats importados puedes omitir este paso. Para enviar mensajes usa tu cuenta de la plataforma de DeepSeek.',
      alt: 'Campo para la clave y botón de verificación',
      steps: [
        [
          'Genera tu clave',
          'Entra en la plataforma oficial desde el enlace inferior y abre API Keys. Crea una clave y guárdala en privado. Evita incluirla en chats o capturas.',
        ],
        [
          'Valida la conexión',
          'En «{api}», abre DeepSeek, pega la clave y pulsa «{settingsVerifySave}».',
        ],
        [
          'Envía un mensaje breve',
          'Abre un chat nuevo y pide «Responde solo sí». Consulta el consumo en la plataforma.',
        ],
        [
          'Si falla la conexión',
          'Comprueba la clave y el saldo de la API. Si falla solo en la web, prueba la versión de Android o Windows para descartar restricciones del navegador.',
        ],
      ],
      note: 'DeepSeek gestiona las recargas y los cargos. La verificación y el mensaje de prueba pueden consumir saldo de la API.',
    },
    'mobile-agent': {
      title: 'Prepara un club de lectura con Agent en el móvil',
      lead: 'Pide primero un plan. Tras revisar la hora y el lugar, crea la invitación, el programa y la hoja de inscripción.',
      alt: 'Archivos del club de lectura disponibles en Android',
      steps: [
        [
          'Activa Agent en Android',
          'En «{agent}», activa «{assistantAskMode}». Abre un chat nuevo, elige Agent y un modelo que admita llamadas a herramientas.',
        ],
        [
          'Revisa el plan',
          'Selecciona «{agentModePlan}» y envía el ejemplo. Ajusta la duración y los campos de inscripción. Cuando estés conforme, pulsa «{agentApprovePlan}».',
        ],
        [
          'Sigue el progreso',
          'Consulta el plan encima del cuadro de texto. Abre cada paso en la respuesta para ver los detalles. Si Agent pregunta algo, marca tu respuesta y envíala.',
        ],
        [
          'Abre los archivos',
          'Comprueba el lugar y la hora, la duración del programa y las columnas del formulario. Guarda los originales antes de compartirlos.',
        ],
      ],
      example:
        'Organiza un club de lectura el sábado a las 16:00 en la librería del río. Crea una invitación HTML, un programa de una hora y un CSV con solo el alias y el título del libro. Primero enséñame el plan.',
      note: 'Agent está desactivado inicialmente. Una tarea puede requerir varias consultas al modelo. Este ejemplo no necesita controlar otras aplicaciones. Instala el entorno solo si necesitas Python o Node.js.',
    },
  },
}
