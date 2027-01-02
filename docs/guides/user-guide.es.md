# FreeSeek · Guía de uso

[FreeSeek](../locales/es/README.md) · [Abrir en la web](https://wikg1018.github.io/FreeSeekApp/) · [Guías](https://wikg1018.github.io/FreeSeekApp/es/#guides) · [Otros idiomas](../README.md#languages)

## Descargar FreeSeek

Elige el APK para Android o el instalador x64 para Windows. La versión web requiere que el proveedor acepte conexiones desde el navegador. [Versiones y sumas de verificación](https://github.com/WikG1018/FreeSeekApp/releases/latest)

En un iPhone o iPad, abre la versión web en Safari y elige Añadir a pantalla de inicio en el menú Compartir. Usa el mismo acceso en adelante y exporta un ZIP antes de cambiar de navegador.

> FreeSeek está disponible en 13 idiomas en Android, Windows y la web. Puedes usar el idioma del sistema o elegir otro en la aplicación.

## Idioma de la aplicación

En la web, abre **Ajustes → Apariencia e idioma → Idioma de la aplicación** y busca Español. Necesitas conexión la primera vez. Elige **Usar el idioma del sistema** para volver al idioma del dispositivo. Los mensajes guardados conservan su idioma. Si quieres respuestas en español, pídelo en el chat.

## Cómo configurar la clave de API de DeepSeek en FreeSeek

Si solo vas a leer los chats importados puedes omitir este paso. Para enviar mensajes usa tu cuenta de la plataforma de DeepSeek.

1. **Genera tu clave** Entra en la plataforma oficial desde el enlace inferior y abre API Keys. Crea una clave y guárdala en privado. Evita incluirla en chats o capturas.
2. **Valida la conexión** En «Ajustes → Servicio API», abre DeepSeek, pega la clave y pulsa «Verificar y guardar».
3. **Envía un mensaje breve** Abre un chat nuevo y pide «Responde solo sí». Consulta el consumo en la plataforma.
4. **Si falla la conexión** Comprueba la clave y el saldo de la API. Si falla solo en la web, prueba la versión de Android o Windows para descartar restricciones del navegador.

DeepSeek gestiona las recargas y los cargos. La verificación y el mensaje de prueba pueden consumir saldo de la API.

[Ver los pasos](https://wikg1018.github.io/FreeSeekApp/es/guides/deepseek-api-key/) · [Crear una clave de DeepSeek](https://platform.deepseek.com/api_keys) · [Consultar el consumo](https://platform.deepseek.com/usage) · [Precios de DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

Para un servicio compatible con OpenAI, abre **Ajustes → Servicio API → Configuración avanzada de API**, introduce la dirección del proveedor, la clave y el ID del modelo, y pulsa **Probar modelo**. Si solo falla en la web, comprueba que el proveedor permita solicitudes del navegador desde este sitio.

## Cómo seguir una conversación al alcanzar el límite de DeepSeek

Exporta el historial de la aplicación oficial y sigue con una cuenta de API. Importar el chat no modifica el límite de la cuenta original.

1. **Descarga el archivo original** En la aplicación de DeepSeek, abre los ajustes de datos y solicita la exportación del historial. Guarda el ZIP sin descomprimirlo.
2. **Abre el ZIP en FreeSeek** Ve a «Ajustes → Gestión de datos → Importar historial de chats» y selecciona el archivo. Si es grande, mantén abierta la aplicación durante la importación.
3. **Comprueba los duplicados** Dos chats con el mismo título pueden ser distintos. Si hay un conflicto, compara las fechas y elige qué versión conservar antes de combinar los datos.
4. **Vuelve a la última escena** Busca un personaje en el panel lateral y revisa la última respuesta. Valida la clave en «Ajustes → Servicio API». Vuelve a adjuntar cualquier original que falte en la exportación.

   > ¿Cuáles son las dos pistas sin resolver del capítulo anterior? Espera a que elija una antes de escribir la siguiente escena.

La importación y la lectura son locales. Al enviar un mensaje, el proveedor recibe el contexto pertinente y contabiliza el uso de su API.

[Ver los pasos](https://wikg1018.github.io/FreeSeekApp/es/guides/import-deepseek/) · [Precios de DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

## Buscar y organizar una conversación larga

Escribe una frase en la barra lateral y selecciona la coincidencia para volver al mensaje. Para buscar imágenes, activa **Buscar** y describe lo que buscas. También puedes recortar una foto y enviar solo esa parte. El buscador recibirá tu consulta o la imagen seleccionada.

Abre el menú del chat en la barra lateral y elige **Resumir y comprimir contexto**. En **Alcance del resumen** puedes conservar los intercambios más recientes o elegir un tramo para esta vez. El resumen consume cuota del modelo. El original sigue en el dispositivo. Si algún fragmento falla, FreeSeek lo conserva y continúa con el siguiente.

En **Ajustes → Memoria y agentes** puedes revisar las preferencias guardadas, desactivar la organización automática y borrar recuerdos concretos. Los que guarden relación con la consulta pueden enviarse al modelo.

En el ordenador, abre **Ajustes → Memoria (experimental)**. Las conexiones personalizadas nuevas tienen la memoria desactivada. Puedes dar permiso a cada una en **Detalles de memoria**. Inicia las tareas de Agent en el móvil. En el ordenador puedes ver el historial y los archivos importados.

## Cómo escuchar una novela de DeepSeek con Xiaomi MiMo

Empieza con una conversación breve entre dos personajes. Comprueba los nombres, las voces y la pronunciación en tu idioma antes de leer un capítulo entero.

1. **Elige el modo de lectura** En «Ajustes → Preferencias del chat → Modo de lectura», elige «Voces de personajes». Puedes seguir usando DeepSeek para escribir.
2. **Conecta MiMo** En «Servicio de voz», selecciona Xiaomi MiMo. Si creas una clave con el enlace inferior, elige la API de pago por uso. También puedes reutilizar una conexión.
3. **Prueba una escena** Escucha las muestras del narrador y del protagonista. Guarda los cambios, envía el ejemplo y pulsa «Leer» en la respuesta.

   > En un faro, Mina pregunta a Leo quién escribió la carta. Identifica a los hablantes, incluye dos frases de cada uno y una línea de narración.
4. **Reúne los apodos** En la lista de personajes de la parte superior del chat, añade el apodo como alias. Si una voz no encaja, cambia su descripción y vuelve a probarla.

El servicio de voz recibe el texto y las indicaciones de voz. Los idiomas dependen del modelo. La escritura y la síntesis pueden facturarse por separado.

[Ver los pasos](https://wikg1018.github.io/FreeSeekApp/es/guides/mimo-tts/) · [Crear una clave de Xiaomi](https://platform.xiaomimimo.com/#/console/api-keys) · [Tarifas de MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Cómo sincronizar los chats entre Android y Windows

Abre «Ajustes → Gestión de datos → Sincronización entre dispositivos» en ambos dispositivos. Si solo quieres pasar los chats una vez, puedes usar un ZIP.

1. **En la misma red wifi** Activa «Red local» en ambos equipos. Elige «Iniciar sincronización» en uno y «Unirse» en el otro. Escanea o pega el código y compara los números antes de aceptar.
2. **En redes distintas** En «Mi nube», indica la dirección HTTPS de WebDAV, la cuenta y la contraseña de aplicación. Un enlace compartido o el panel del NAS no sirve como dirección WebDAV.
3. **Crea otra contraseña para cifrar la copia** Usa al menos 10 caracteres y la misma contraseña de sincronización en ambos equipos. Si la pierdes, no podrás descifrar la copia guardada.
4. **Verifica la última respuesta** Para la nube, pulsa «Sincronizar ahora» en un equipo y después en el otro. Comprueba los adjuntos. La sincronización automática requiere una primera transferencia correcta. En la red local, ambos equipos deben confiar entre sí.

La sincronización es opcional. Si editas el mismo chat en ambos sitios, se conservan las dos versiones. Borrar en uno no borra en el otro. Configura las claves por separado. La nube puede tener costes.

[Ver los pasos](https://wikg1018.github.io/FreeSeekApp/es/guides/sync-android-windows/)

## Antes de cambiar de dispositivo

En **Ajustes → Gestión de datos → Exportar todos los chats**, guarda el ZIP en un lugar seguro fuera del dispositivo. En el nuevo, abre **Ajustes → Gestión de datos → Importar historial de chats** y elige el ZIP sin descomprimirlo. Comprueba la última respuesta y los adjuntos antes de borrar la copia anterior. Vuelve a configurar la clave de API en el nuevo dispositivo.

En la web puedes sincronizar manualmente con un servidor WebDAV que permita el acceso desde el navegador. Para emparejar equipos en la red local, usa las aplicaciones de Android o Windows. El control de otras aplicaciones solo está disponible en Android.

## Prepara un club de lectura con Agent en el móvil

Pide primero un plan. Tras revisar la hora y el lugar, crea la invitación, el programa y la hoja de inscripción.

1. **Activa Agent en Android** En «Ajustes → Memoria y agentes», activa «Permitir elegir el modo Agente». Abre un chat nuevo, elige Agent y un modelo que admita llamadas a herramientas.
2. **Revisa el plan** Selecciona «Plan» y envía el ejemplo. Ajusta la duración y los campos de inscripción. Cuando estés conforme, pulsa «Ejecutar este plan».

   > Organiza un club de lectura el sábado a las 16:00 en la librería del río. Crea una invitación HTML, un programa de una hora y un CSV con solo el alias y el título del libro. Primero enséñame el plan.
3. **Sigue el progreso** Consulta el plan encima del cuadro de texto. Abre cada paso en la respuesta para ver los detalles. Si Agent pregunta algo, marca tu respuesta y envíala.
4. **Abre los archivos** Comprueba el lugar y la hora, la duración del programa y las columnas del formulario. Guarda los originales antes de compartirlos.

Agent está desactivado inicialmente. Una tarea puede requerir varias consultas al modelo. Este ejemplo no necesita controlar otras aplicaciones. Instala el entorno solo si necesitas Python o Node.js.

[Ver los pasos](https://wikg1018.github.io/FreeSeekApp/es/guides/mobile-agent/)

## ¿Dónde se guardan mis chats?

Las conversaciones y los adjuntos se guardan en el dispositivo de forma predeterminada. Al enviar una pregunta, el proveedor recibe el contenido necesario. Puedes exportar un ZIP o activar la sincronización entre dispositivos.

## Consumo y coste

Las cifras de FreeSeek son estimaciones. Generar texto y sintetizar voz pueden tener tarifas distintas. Consulta el precio del modelo de voz antes de escuchar un capítulo entero. [Consultar las tarifas de MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Si falla la carga de una foto en el iPhone

El indicador 2/2 identifica la segunda versión de la respuesta. Si ves un aviso de cambios sin guardar, pulsa **Hacer copia de chats sin guardar** y guarda el ZIP en Archivos antes de salir. Conserva los datos del sitio en Safari y el icono de inicio. Si el original no se puede leer, elígelo de nuevo con el botón +. Si el proveedor rechaza la carga, comprueba los permisos y los límites de archivos.

Si el problema persiste, usa **Ajustes → Acerca de FreeSeek → Guardar diagnóstico en un archivo**. Indica la hora, la versión y los pasos para reproducir el fallo. Revisa el archivo antes de compartirlo y evita publicar claves, fotos o conversaciones. [GitHub Issues](https://github.com/WikG1018/FreeSeekApp/issues)

FreeSeek es un cliente independiente basado en chat-demo de DeepSeek. No está afiliado a DeepSeek. [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) · [MIT](https://github.com/WikG1018/FreeSeekApp/blob/master/LICENSE)
