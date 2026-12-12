// Import before defining or re-exporting handlers so all modules inherit the runtime identity.
import { setGlobalOptions } from 'firebase-functions/v2/options';

setGlobalOptions({ serviceAccount: 'festival-runtime@hs-bokseong.iam.gserviceaccount.com' });
