// The browser version, with pretend accounts and a pretend AI (web/tests/fakes.py).
import {defineConfig} from '@playwright/test';
const command='npx vite build --config vite.web.config.ts && node scripts/python.mjs -m web.tests.fakes';
export default defineConfig({testDir:'./web/e2e',timeout:30000,workers:2,use:{screenshot:'only-on-failure',actionTimeout:10000,baseURL:'http://127.0.0.1:4310',viewport:{width:1320,height:900}},webServer:{command,url:'http://127.0.0.1:4310/chemez/healthz',timeout:90000,reuseExistingServer:!process.env.CI,env:{...process.env as Record<string,string>,CHEMEZ_WEB_FRAMES:'http://127.0.0.1:4311'}}});
