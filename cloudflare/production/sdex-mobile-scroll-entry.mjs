export * from '../worker.mjs';
import original from '../worker.mjs';
import assets from './sdex-mobile-scroll-assets.mjs';
import {withMobileScroll} from './sdex-mobile-scroll-response.mjs';
export default withMobileScroll(original,assets);
