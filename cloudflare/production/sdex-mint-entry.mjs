export * from './sdex-mobile-scroll-entry.mjs';
import original from './sdex-mobile-scroll-entry.mjs';
import assets from './sdex-mint-assets.mjs';
import {withMintAssets} from './sdex-mint-response.mjs';
import {withDetectionShell} from './detection-shell-v1.mjs';
export default withDetectionShell(withMintAssets(original,assets));
