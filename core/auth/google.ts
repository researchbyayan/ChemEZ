import {createAuthClient} from '@neon/auth';

const auth = createAuthClient('https://ep-fancy-bar-beg72s8c.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth');
import styles from './status.css?inline';
import logo from '../../assets/logo.svg?inline';

const style = document.createElement('style');
style.textContent = styles;
document.head.append(style);
const viewport = document.createElement('meta');
viewport.name = 'viewport';
viewport.content = 'width=device-width, initial-scale=1';
document.head.append(viewport);
document.body.innerHTML = '<main><header><img alt="">ChemEZ</header><section role="status" aria-live="polite"><h1></h1><p></p></section></main>';
document.querySelector('img')!.src = logo;
function showState(state: string, title: string, detail: string) {
  document.querySelector('main')!.dataset.state = state;
  document.querySelector('h1')!.textContent = title;
  document.querySelector('p')!.textContent = detail;
  document.title = title + ' | ChemEZ';
}
showState('pending', 'Signing In…', 'Connecting your Google account to ChemEZ.');
async function authenticate() {
  if (!location.pathname.endsWith('/finish')) {
    const callbackURL = new URL('finish', location.href).href;
    const result = await auth.signIn.social({provider:'google', callbackURL});
    if (result.error) throw Error();
    return;
  }
  const session = await auth.getSession();
  if (session.error || !session.data?.user) throw Error();
  const {data} = await auth.token();
  if (!data?.token) throw Error();
  const response = await fetch(new URL('complete', location.href), {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:data.token})});
  if (!response.ok) throw Error();
  showState('success', 'You Are Signed In', 'Close this tab and return to the ChemEZ desktop app.');
}
authenticate().catch(() => { showState('error', 'Sign-In Did Not Finish', 'Return to ChemEZ and select Continue with Google to try again.'); });
