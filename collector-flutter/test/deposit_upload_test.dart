import 'package:bank_collector/deposit_upload.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('기한 경과와 일시 실패 뒤에도 정상 알림을 전달한다', () async {
    final now = DateTime.now();
    final attempted = <int>[];
    final result = await uploadDeposits<int>([0, 1, 2, 3],
      (n) => n == 0 ? now.subtract(const Duration(hours: 5)) : now,
      (n) async {
        attempted.add(n);
        if (n == 1) throw Exception('offline');
        if (n == 2) throw StateError('expired');
      }, isExpiredError: (error) => error is StateError);
    expect(attempted, [1, 2, 3]);
    expect(result, (sent: 1, expired: 2, retry: 1));
  });
}
