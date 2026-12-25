import 'package:bank_collector/main.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:material_ui/material_ui.dart';

void main() {
  testWidgets('최근 성공 뒤에도 거절을 우선 표시하고 성공 시 해제', (tester) async {
    Future<void> show(String? reason) => tester.pumpWidget(MaterialApp(
      theme: collectorTheme(),
      home: Scaffold(body: CollectorStatus(
        registered: true, access: true, signalAt: DateTime.now().millisecondsSinceEpoch,
        rejectReason: reason,
      )),
    ));
    await show('passkey_session_invalid');
    expect(find.text('로그인이 만료되었습니다. 로그아웃한 뒤 다시 로그인하세요.'), findsOneWidget);
    await show('permission_denied');
    expect(find.textContaining('연결 권한이 없습니다'), findsOneWidget);
    await show(null);
    expect(find.text('서버 연결됨'), findsOneWidget);
  });

  test('자동 충전 대상은 활성 입금 확인 담당자와 관리자만 허용', () {
    CollectorAccess access(String role, {String status = 'active', String uid = 'a'}) =>
        collectorAccess('a', '1234', {'uid': uid, 'role': role, 'status': status});
    expect(access('deposit_checker'), CollectorAccess.collect);
    for (final role in ['admin1', 'admin']) {
      expect(access(role), CollectorAccess.collect);
      expect(access(role, status: 'suspended'), CollectorAccess.denied);
      expect(access(role, uid: 'b'), CollectorAccess.denied);
    }
    for (final role in ['admin2', 'field_admin', 'admin3', 'member', 'teacher', 'booth_rep', 'shop', '']) {
      expect(access(role), CollectorAccess.denied);
    }
    expect(access('deposit_checker', status: 'suspended'), CollectorAccess.denied);
    expect(access('deposit_checker', uid: 'b'), CollectorAccess.denied);
    for (final role in ['deposit_checker', 'admin1', 'admin']) {
      final profile = {'uid': 'a', 'role': role, 'status': 'active'};
      expect(collectorAccess('a', 'a', {...profile, 'withdrawalId': 'pending'}), CollectorAccess.denied);
      expect(collectorAccess('a', 'a', {...profile, 'systemMerchant': true}), CollectorAccess.denied);
    }
    expect(collectorAccess('a', 'a', null), CollectorAccess.denied);
  });
  testWidgets('신호가 오기 전에는 연결된 것으로 표시하지 않는다', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    Future<void> show(int at) => tester.pumpWidget(MaterialApp(theme: collectorTheme(),
      home: Scaffold(body: CollectorStatus(registered: true, access: true, signalAt: at))));
    await show(0);
    expect(find.text('첫 연결 대기 중'), findsOneWidget);
    await show(DateTime.now().millisecondsSinceEpoch);
    expect(find.text('서버 연결됨'), findsOneWidget);
    await show(DateTime.now().millisecondsSinceEpoch - 181000);
    expect(find.text('연결 확인 필요'), findsOneWidget);
  });

  testWidgets('유출된 조합만 별도 확인하고 기본 세션으로 진입하지 않는다', (tester) async {
    const channel = MethodChannel('kr.hsbokseong.bankcollector/notifications');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    var reports = 0;
    await tester.pumpWidget(MaterialApp(theme: collectorTheme(), home: LoginPage(reportExposure:(email,password) async {
      expect(email,'test@example.invalid');
      reports++;
    })));
    for (final leaked in [true, null]) {
      var calls = 0;
      messenger.setMockMethodCallHandler(channel, (call) async {
        expect(call.method, 'checkPasswordExposure');
        calls++;
        return leaked;
      });
      await tester.enterText(find.byType(TextField).first, 'test@example.invalid');
      await tester.enterText(find.byType(TextField).last, 'test-password');
      await tester.ensureVisible(find.text('로그인'));
      await tester.tap(find.text('로그인'));
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(reports, 1);
      expect(find.textContaining(leaked == true ? '유출된 이메일' : '확인할 수 없어'), findsOneWidget);
      if (leaked == true) expect(find.text('test-password'), findsNothing);
    }
  });

  testWidgets('수집기 기본 화면을 표시한다', (WidgetTester tester) async {
    await tester.pumpWidget(CollectorApp(startupFailure: StartupFailure.firebase('test')));
    await tester.pump();

    expect(find.text('Firebase를 초기화하지 못했습니다.'), findsOneWidget);
  });
}
