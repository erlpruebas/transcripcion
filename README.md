# Transcripción

Convierte audio en texto y descarga el resultado en Word, Markdown o texto plano.

## Desarrollo local

Instala las dependencias con `npm.cmd ci` en Windows (`npm ci` en otros sistemas). Define `VITE_GEMINI_API_KEY` en `.env.local` e inicia la aplicación con `npm.cmd run dev`. Para compilar, ejecuta `npm.cmd run build`.

## GitHub Pages

1. En **Settings → Pages**, elige **GitHub Actions** como fuente.
2. En **Settings → Secrets and variables → Actions**, crea un secreto de repositorio llamado `GEMINI_API_KEY` con tu clave de Gemini.
3. Envía los cambios a `main` o ejecuta el workflow manualmente desde **Actions**.

El workflow genera `runtime-key.js` durante el despliegue. XOR ofusca la clave, pero cualquier visitante del sitio puede recuperarla desde el navegador.

## Cambiar el modelo

En GitHub, abre `public/config-modelo.json` en `main`, pulsa el lápiz de edición y cambia `opcion` por `1`, `2`, `3` o `4`. Guarda el cambio en `main` para que GitHub Actions vuelva a publicar el sitio. El identificador elegido debe estar disponible para la clave configurada.
