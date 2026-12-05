import { generateVapidKeys } from "../push/webpush";

// Print a new VAPID key pair for Web Push. Put them in the env of BOTH the web
// app and the worker. Changing them later invalidates every device's alerts
// (people have to turn alerts on again), so generate once per environment.
const k = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nVAPID_SUBJECT=mailto:you@yourdomain.com`);
