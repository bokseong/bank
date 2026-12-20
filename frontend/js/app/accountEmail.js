import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";

export function accountEmail(kind, email) {
  return httpsCallable(functions, "sendAccountEmail", {limitedUseAppCheckTokens:true})(
    email ? {kind, email} : {kind}
  );
}
