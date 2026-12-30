import type { HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createPiAdapter } from './adapter.js';

const pi: HarnessPlugin = async (host) => host.sessions(await createPiAdapter(host));
export default pi;
