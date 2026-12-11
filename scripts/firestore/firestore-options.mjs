export async function firestoreOptions(projectId, cliAuth) {
  const clientOptions = {projectId:projectId};
  if (cliAuth) {
    const {credentials, Metadata} = await import('@grpc/grpc-js');
    const {selectAccount, setActiveAccount} = await import('firebase-tools/lib/auth.js');
    const {requireAuth} = await import('firebase-tools/lib/requireAuth.js');
    const {getAccessToken} = await import('firebase-tools/lib/apiv2.js');
    const options = {project:projectId};
    const account = selectAccount(undefined, process.cwd());
    if (!account) throw Error('Sign in with firebase login first.');
    setActiveAccount(options, account);
    await requireAuth(options);
    const authorization = credentials.createFromMetadataGenerator((_, callback) => {
      getAccessToken().then(token => {
        const metadata = new Metadata();
        metadata.set('authorization', 'Bearer ' + token);
        callback(null, metadata);
      }, callback);
    });
    clientOptions.sslCreds = credentials.combineChannelCredentials(credentials.createSsl(), authorization);
  }
  return clientOptions;
}
