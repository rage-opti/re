// Prints the public key the app uses to check signed licences (creates the signing key if needed).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const L = require('./licences');
console.log(L.PUBLIC_KEY_B64);
