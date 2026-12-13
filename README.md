# Transcripción

Convierte audio en texto y descarga el resultado en Word (.docx), PDF (.pdf), Markdown (.md) o texto plano (.txt). Puedes entrar con una invitación o guardar tu propia clave API de Gemini, Groq, OpenRouter u OpenAI en Configuración.

## Arquitectura vigente

La aplicación se reparte en tres piezas:

- **GitHub Pages** sirve únicamente la interfaz (HTML, CSS y JavaScript). No guarda ninguna clave compartida.
- **Google Sheets + Apps Script** (`apps-script/Code.gs`) gestionan las invitaciones, la administración y las estadísticas:
  - El canje actual es `redeem_secure`: valida la invitación en el servidor y devuelve un token personal, no una clave de API.
  - Permite revocar el acceso de forma individual, por persona, sin afectar al resto.
  - Guarda el modelo activo de Gemini y las estadísticas de uso. Los registros de transcripción y descarga se atribuyen por `jobId`, el identificador del trabajo que devuelve Render.
  - La hoja es privada y se protege con la contraseña de administración del panel.
- **Servidor de Render** (`erlpruebas/transcripcion-render`) guarda la clave compartida de Gemini y procesa los audios:
  - Audios pequeños: Gemini directamente.
  - Audios grandes (más de 10 MiB): mediante Gemini Files, con seguimiento del trabajo hasta que el archivo está listo.

Las invitaciones se comparten con un enlace del tipo `?acceso=<palabra>#invitacion=<código>`: la palabra va en la consulta y el código solo en el fragmento de la URL. Cada persona invitada queda registrada y su acceso puede revocarse esa persona sin tocar a las demás.

## Pruebas aisladas antes de publicar

Antes de tocar producción, prueba cualquier cambio en la ruta aislada `/app-pruebas/`:

1. Publica primero la versión de prueba en `/app-pruebas/` (misma interfaz, sin sustituir la página pública).
2. Comprueba en esa copia el recorrido completo: canje de invitación, transcripción pequeña y grande, descarga y registro con `jobId`.
3. Solo si la prueba aislada funciona, sigue los pasos de publicación de abajo.

## Pasos de publicación (en orden)

1. **Actualiza Apps Script**: pega `apps-script/Code.gs` en tu proyecto, añade la propiedad `RENDER_BRIDGE_TOKEN` con un valor secreto compartido con Render, guarda y crea una nueva implementación de aplicación web (ejecutar como el propietario, acceso para cualquier persona).
2. **Despliega Render**: despliega `erlpruebas/transcripcion-render` y comprueba que `GET /healthz` responde `200`.
3. **Retira las implementaciones antiguas que servían `redeem`**: el canje antiguo entregaba la clave compartida al navegador. Desactívalo o sustitúyelo por `redeem_secure` para que ninguna dirección siga entregando claves.
4. **Revoca la clave compartida antigua** en el proveedor, por si alguna copia quedó en navegadores.
5. **Publica en GitHub Pages**: envía a `main` o ejecuta el workflow *Desplegar Transcripción en GitHub Pages* desde Actions. El workflow ejecuta las pruebas antes de compilar.

Configura las direcciones en `public/config-app.json`: `scriptUrl` (Apps Script), `sheetUrl` (enlace rápido a la hoja, opcional) y `renderUrl` (servidor de Render).

## Desarrollo local

En Windows usa `npm.cmd`:

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run dev
npm.cmd run build
```

- `npm.cmd test` ejecuta las pruebas de la interfaz (Vitest) y las de Apps Script.
- `npm.cmd run dev` arranca el servidor de desarrollo de Vite.
- `npm.cmd run build` compila y deja el resultado en `dist/`.
- Para desarrollo en local puedes definir `VITE_GEMINI_API_KEY` en `.env.local` y usar tu propia clave de Gemini; no la subas al repositorio.

## Modo desarrollador

Abre el panel con cinco clics seguidos en el título de la cabecera o con `#admin` al final de la URL, y entra con la contraseña maestra. Desde ahí administras palabras de invitación y enlaces para copiar, personas invitadas y su revocación, el modelo activo y las estadísticas de uso.
