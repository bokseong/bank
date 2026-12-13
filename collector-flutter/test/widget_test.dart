import 'package:bank_collector/main.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('자동 충전 대상은 활성 입금 확인 담당자와 1급 관리자만 허용', () {
    CollectorAccess access(String role, {String status = 'active', String uid = 'a'}) =>
        collectorAccess('a', '1234', {'uid': uid, 'role': role, 'status': status});
    expect(access('deposit_checker'), CollectorAccess.collect);
    for (final role in ['admin1', 'admin']) {
      expect(access(role), CollectorAccess.collect);
      expect(access(role, status: 'suspended'), CollectorAccess.denied);
      expect(access(role, uid: 'b'), CollectorAccess.denied);
    }
    for (final role in ['admin2', 'admin3', 'member', 'teacher', 'booth_rep', '']) {
      expect(access(role), CollectorAccess.denied);
    }
    expect(access('deposit_checker', status: 'suspended'), CollectorAccess.denied);
    expect(access('deposit_checker', uid: 'b'), CollectorAccess.denied);
    expect(collectorAccess('a', 'a', null), CollectorAccess.denied);
  });
  testWidgets('수집기 기본 화면을 표시한다', (WidgetTester tester) async {
    await tester.pumpWidget(CollectorApp(startupFailure: StartupFailure.firebase('test')));
    await tester.pump();

    expect(find.text('Firebase를 초기화하지 못했습니다.'), findsOneWidget);
  });
}
