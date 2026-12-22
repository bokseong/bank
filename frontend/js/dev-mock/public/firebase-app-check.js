// 미리보기 모드: App Check는 항상 통과한 것으로 본다.
export class ReCaptchaEnterpriseProvider { constructor(siteKey) { this.siteKey = siteKey; } }
export const initializeAppCheck = () => ({});
export const getToken = async () => ({ token: "dev-mock-app-check" });

export const onTokenChanged = () => () => {};
