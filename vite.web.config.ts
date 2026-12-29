// The browser version (web/server.py serves the result at /chemez/). The desktop build stays in vite.config.ts.
import {readFileSync} from 'node:fs';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';
import {pruneLegacyFontAwesome} from './vite.config.ts';
const {version}=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8'));
// Publik's own sign-in opens in a frame; everything else comes from this site.
const CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' data: https://publikhq.com; frame-src 'self' "+(process.env.CHEMEZ_WEB_FRAMES||'https://publikhq.com')+"; object-src 'none'; base-uri 'none'; form-action 'self'";
export default defineConfig({
  root:'core/ui',base:'/chemez/',
  define:{__APP_VERSION__:JSON.stringify(version),__BUILD__:JSON.stringify((process.env.RENDER_GIT_COMMIT||process.env.CHEMEZ_BUILD_COMMIT||'web').slice(0,12))},
  plugins:[react(),pruneLegacyFontAwesome(),{name:'web-csp',transformIndexHtml:html=>html.replace('__CSP__',CSP)}],
  assetsInclude:['**/RDKit_minimal.wasm'],
  build:{outDir:'../../dist-web',emptyOutDir:true,assetsInlineLimit:0,commonjsOptions:{include:[/node_modules/,/desktop\/protocol\.cjs$/]},rollupOptions:{input:'core/ui/web.html'}},
});
