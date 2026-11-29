export function isLiteDeployment(flavor = process.env.DEEP_SIGNAL_APP_FLAVOR ?? process.env.VITE_APP_FLAVOR) {
  return flavor !== 'max';
}
