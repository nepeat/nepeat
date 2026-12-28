/**
 * Stands in for the pixel libraries of glTF-Transform (see vite.config.ts). They build code from strings, which the
 * security policy forbids, and nothing here uses them.
 */
const refuse = () => {
  throw new Error('The pixel functions of glTF-Transform are not part of the app');
};
export default refuse;
export { refuse as getPixels, refuse as lanczos2, refuse as lanczos3, refuse as savePixels };
