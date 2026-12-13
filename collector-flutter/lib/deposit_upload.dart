bool depositExpired(DateTime receivedAt) =>
    DateTime.now().difference(receivedAt) > const Duration(hours: 4);

Future<({int sent, int expired, int retry})> uploadDeposits<T>(
    List<T> events, DateTime Function(T) receivedAt, Future<void> Function(T) send,
    {required bool Function(Object) isExpiredError}) async {
  var sent = 0, expired = 0, retry = 0;
  for (final event in events) {
    if (depositExpired(receivedAt(event))) {
      expired++;
      continue;
    }
    try {
      await send(event);
      sent++;
    } catch (error) {
      if (isExpiredError(error)) {
        expired++;
      } else {
        retry++;
      }
    }
  }
  return (sent: sent, expired: expired, retry: retry);
}
