# Transcripción

Convierte audio en texto con Gemini, Groq, OpenRouter u OpenAI y descarga el resultado en Word (.docx), PDF (.pdf), Markdown (.md) o texto plano (.txt). Puedes canjear una invitación o guardar tu propia clave API en Configuración.

## Conectar Google Sheets

1. Crea una hoja de cálculo privada. Abre **Extensiones → Apps Script**, pega el contenido de [apps-script/Code.gs](apps-script/Code.gs) en `Code.gs` y guarda.
2. En **Configuración del proyecto → Propiedades del script**, añade `ADMIN_PASSWORD` con tu contraseña maestra. Ejecuta `inicializar` desde el editor y concede los permisos. Se crearán las hojas `Config`, `Claves_API`, `Claves_Acceso` y `Registro_Uso`.
3. En **Implementar → Nueva implementación**, elige **Aplicación web**, **Ejecutar como: Yo** y acceso **Cualquier persona**, también sin iniciar sesión. Copia la URL de la aplicación web que termina en `/exec`.
4. Pega esa URL en `scriptUrl` de [public/config-app.json](public/config-app.json). Puedes poner la URL de la hoja de cálculo en `sheetUrl` para el acceso rápido desde el panel.
5. Publica el sitio. Abre el Modo Desarrollador con cinco clics seguidos en el título de la cabecera o con `#admin` al final de la URL. Entra con la contraseña maestra, añade y activa una clave API, crea una palabra clave y usa **Copiar enlace** para compartir la invitación.

El panel administra las invitaciones, la clave para nuevas instalaciones y el modelo activo de Gemini. Cada invitación canjeada entrega una copia de la clave al navegador. Si cancelas una palabra, las instalaciones anteriores conservan la clave que recibieron. Gestiona la revocación de esa clave desde su proveedor. El registro guarda actividad por identificador de navegador, palabra y proveedor, con datos como la duración aproximada y el formato de descarga.

## GitHub Pages

En **Settings → Pages**, elige **GitHub Actions** como fuente. Envía los cambios a `main` o ejecuta el workflow manualmente desde **Actions**. Los archivos publicados solo necesitan la configuración de URLs. Guarda las claves compartidas en la hoja privada.

## Desarrollo local

Ejecuta `npm.cmd ci` y luego `npm.cmd run dev` en Windows. En otros sistemas, usa `npm`. Puedes definir `VITE_GEMINI_API_KEY` en `.env.local` para usar Gemini durante el desarrollo. Con `scriptUrl` vacío, la app admite claves propias y lee el modelo de Gemini de [public/config-modelo.json](public/config-modelo.json). Ejecuta `npm.cmd run build` para compilar.
