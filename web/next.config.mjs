/** Static export: the app is plain HTML + JS talking to Stellar RPC from the browser. */
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
export default {
  output: 'export',
  basePath,
  images: { unoptimized: true },
  trailingSlash: true,
};
