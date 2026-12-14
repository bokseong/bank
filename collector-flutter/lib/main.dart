import 'deposit_upload.dart';
import 'dart:async';
import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:material_ui/material_ui.dart';

import 'firebase_options.dart';

const _channel = MethodChannel('kr.hsbokseong.bankcollector/notifications');
const _androidFraudDefenseSiteKey = '6LfQHTAuAAAAAI-TppGXtjKhb1x55_A0PKvg4CJJ';

// Google Cloud Console의 OAuth 2.0 "Web client" ID입니다. Android Google
// Sign-In SDK는 Firebase ID 토큰을 요청할 때 이 server client ID가 필요합니다.
const _googleServerClientId =
    '923295250107-nko4qdq78q0vlqqahi39s4oig9nn48ju.apps.googleusercontent.com';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Paint immediately while Firebase verifies the device. No account UI before App Check.
  runApp(const MaterialApp(debugShowCheckedModeBanner: false,
      home: Scaffold(body: Center(child: CircularProgressIndicator()))));
  await WidgetsBinding.instance.endOfFrame;
  StartupFailure? startupFailure;
  try {
    await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    );
  } catch (error) {
    startupFailure = StartupFailure.firebase(error);
  }

  if (startupFailure == null) {
    try {
      await FirebaseAppCheck.instance.activate(
        providerAndroid: kDebugMode
            ? const AndroidDebugProvider()
            : const AndroidReCaptchaProvider(_androidFraudDefenseSiteKey),
      );
      await FirebaseAppCheck.instance.setTokenAutoRefreshEnabled(true);

      // 운영 APK는 Fraud Defense가 발급한 App Check 토큰이 있어야만
      // Firebase 서비스에 접근한다.
      if (!kDebugMode) {
        final token = await FirebaseAppCheck.instance.getToken(true);
        if (token == null || token.isEmpty) {
          throw StateError('Fraud Defense App Check 토큰을 발급하지 못했습니다.');
        }
      }
    } catch (error) {
      startupFailure = StartupFailure.appCheck(error);
    }
  }

  if (startupFailure == null) {
    try {
      await GoogleSignIn.instance.initialize(
        serverClientId: _googleServerClientId,
      );
    } catch (error) {
      startupFailure = StartupFailure.googleSignIn(error);
    }
  }
  runApp(CollectorApp(startupFailure: startupFailure));
}

class StartupFailure {
  const StartupFailure._(this.title, this.message, this.error);

  factory StartupFailure.firebase(Object error) => StartupFailure._(
    'Firebase를 초기화하지 못했습니다.',
    '앱 설정 또는 네트워크 연결을 확인해 주세요.',
    error,
  );

  factory StartupFailure.appCheck(Object error) => StartupFailure._(
    '보안 확인을 완료하지 못했습니다.',
    '입금 확인 앱의 Fraud Defense(App Check) 설정 또는 네트워크 연결을 확인해 주세요.',
    error,
  );

  factory StartupFailure.googleSignIn(Object error) => StartupFailure._(
    '로그인 기능을 준비하지 못했습니다.',
    'Google 로그인 설정 또는 네트워크 연결을 확인해 주세요.',
    error,
  );

  final String title;
  final String message;
  final Object error;
}

const _blue = Color(0xff2261d8);
const _navy = Color(0xff182a50);
const _line = Color(0xffd8e4ff);
const _pale = Color(0xffeaf1ff);

ThemeData collectorTheme() {
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(14));
  const buttonText = TextStyle(fontSize: 16, fontWeight: FontWeight.bold);
  return ThemeData(
    useMaterial3: true,
    scaffoldBackgroundColor: const Color(0xfff5f8ff),
    colorScheme: ColorScheme.fromSeed(seedColor: _blue).copyWith(
      primary: _blue, onPrimary: Colors.white, onSurface: _navy,
      secondaryContainer: _pale, onSecondaryContainer: _blue, surface: Colors.white,
    ),
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.white, foregroundColor: _navy,
      surfaceTintColor: Colors.transparent, centerTitle: true,
      titleTextStyle: TextStyle(color: _navy,fontSize: 20,fontWeight: FontWeight.bold),
      shape: Border(bottom: BorderSide(color: _line)),
    ),
    cardTheme: CardThemeData(
      margin: EdgeInsets.zero, elevation: 0, color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18),side: const BorderSide(color: _line)),
    ),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(
      minimumSize: const Size(0,52),shape: shape,textStyle: buttonText,
    )),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(
      minimumSize: const Size(0,50),shape: shape,side: const BorderSide(color: _line),
      textStyle: buttonText,backgroundColor: Colors.white,
    )),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,fillColor: Colors.white,
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14),borderSide: const BorderSide(color: _line)),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14),borderSide: const BorderSide(color: _blue,width: 2)),
    ),
  );
}

class CollectorStatus extends StatelessWidget {
  const CollectorStatus({super.key,required this.registered,required this.access,required this.signalAt});
  final bool registered, access;
  final int signalAt;
  @override
  Widget build(BuildContext context) {
    final age = DateTime.now().millisecondsSinceEpoch - signalAt;
    final online = registered && access && signalAt > 0 && age >= 0 && age < 180000;
    final title = !registered ? '기기 등록 필요' : !access ? '알림 접근 권한 필요'
        : online ? '서버 연결됨' : signalAt == 0 ? '첫 연결 대기 중' : '연결 확인 필요';
    final detail = !registered ? '관리자에게 아래 등록 정보를 전달한 뒤 다시 로그인하세요.'
        : !access ? '설정에서 입금 확인기의 알림 접근을 허용하세요.'
        : signalAt == 0 ? '1분마다 연결을 확인합니다. 계속 대기 중이면 기기 등록과 네트워크를 확인하세요.'
        : '마지막 서버 응답  ${DateTime.fromMillisecondsSinceEpoch(signalAt).toLocal().toString().substring(5,19)}';
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(color: online ? _blue : _navy,borderRadius: BorderRadius.circular(20)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(online ? Icons.check_circle : Icons.info_outline,color: online ? Colors.white : const Color(0xffffcc34)),
          const SizedBox(width: 10),
          Expanded(child: Text(title,style: const TextStyle(color: Colors.white,fontWeight: FontWeight.bold,fontSize: 21))),
        ]),
        const SizedBox(height: 10),
        Text(detail,style: const TextStyle(color: Colors.white,height: 1.5)),
      ]),
    );
  }
}

class CollectorApp extends StatelessWidget {
  const CollectorApp({super.key, this.startupFailure});

  final StartupFailure? startupFailure;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: '복성고 입금 확인기',
    debugShowCheckedModeBanner: false,
    theme: collectorTheme(),
    home: startupFailure == null
        ? const AuthenticationGate()
        : SetupErrorPage(failure: startupFailure!),
  );
}

class SetupErrorPage extends StatelessWidget {
  const SetupErrorPage({super.key, required this.failure});

  final StartupFailure failure;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('복성고 입금 확인기')),
    body: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.error_outline, size: 42),
          const SizedBox(height: 16),
          Text(failure.title, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          Text(failure.message),
          const SizedBox(height: 16),
          SelectableText('${failure.error}'),
        ],
      ),
    ),
  );
}

class AuthenticationGate extends StatelessWidget {
  const AuthenticationGate({super.key});

  @override
  Widget build(BuildContext context) => StreamBuilder<User?>(
    stream: FirebaseAuth.instance.authStateChanges(),
    builder: (context, snapshot) {
      if (snapshot.connectionState == ConnectionState.waiting) {
        return const Scaffold(body: Center(child: CircularProgressIndicator()));
      }
      final user = snapshot.data;
      return user == null ? const LoginPage() : AdminOnlyGate(key: ValueKey(user.uid), user: user);
    },
  );
}

Future<Map> _keyCall(Map<String,dynamic> data, {FirebaseApp? app}) async {
  final fn = FirebaseFunctions.instanceFor(app:app, region:'asia-northeast3').httpsCallable(
    'accountPasskey', options:HttpsCallableOptions(limitedUseAppCheckToken:true));
  return (await fn.call(data)).data as Map;
}

Future<void> _passkey({required bool register}) async {
  final start = await _keyCall({'action':register ? 'startRegistration' : 'startLogin'});
  final response = await _channel.invokeMethod<String>('passkey',{
    'options': jsonEncode(start['options']), 'register':register,
  });
  if (response == null) throw const FormatException();
  final result = await _keyCall({'action':register ? 'register' : 'login',
    'requestId':start['requestId'],'response':jsonDecode(response)});
  if (!register) await FirebaseAuth.instance.signInWithCustomToken(result['token'] as String);
}

// A leaked combination must also match the current account. This secondary
// app never emits a session to the collector's auth listener.
Future<void> _reportExposure(String email, String password) async {
  final isolated = await Firebase.initializeApp(name:'exposure-check',options:DefaultFirebaseOptions.currentPlatform);
  final auth = FirebaseAuth.instanceFor(app:isolated);
  try {
    await FirebaseAppCheck.instanceFor(app:isolated).activate(providerAndroid:kDebugMode
        ? const AndroidDebugProvider() : const AndroidReCaptchaProvider(_androidFraudDefenseSiteKey));
    await auth.signInWithEmailAndPassword(email:email,password:password);
    await _keyCall({'action':'exposure'},app:isolated);
  } finally {
    try { await auth.signOut(); } finally { await isolated.delete(); }
  }
}

class LoginPage extends StatefulWidget {
  const LoginPage({super.key, this.reportExposure = _reportExposure});
  final Future<void> Function(String,String) reportExposure;

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _message;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _login() async {
    if (_busy) return;
    final email = _email.text.trim();
    final password = _password.text;
    if (email.isEmpty || password.isEmpty) {
      setState(() => _message = '이메일과 비밀번호를 입력하세요.');
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final leaked = await _channel.invokeMethod<bool>(
        'checkPasswordExposure', {'email': email, 'password': password},
      ).timeout(const Duration(seconds: 18));
      if (!mounted) return;
      if (leaked == true) {
        _password.clear();
        try { await widget.reportExposure(email,password); }
        catch (_) {
          if (mounted) setState(() => _message = '유출된 이메일과 비밀번호 조합입니다. 패스키 차단 여부를 확인할 수 없습니다. 웹에서 비밀번호를 변경하세요.');
          return;
        }
        if (!mounted) return;
        setState(() => _message = '유출된 이메일과 비밀번호 조합입니다. 로그인을 차단했습니다. 복성페이 웹에서 비밀번호를 재설정해 주세요.');
        return;
      }
      if (leaked == null) throw StateError('check-unavailable');
      await FirebaseAuth.instance.signInWithEmailAndPassword(
        email: email,
        password: password,
      );
    } on FirebaseAuthException catch (error) {
      if (mounted) setState(() => _message = error.message ?? '로그인에 실패했습니다.');
    } catch (_) {
      if (mounted) setState(() => _message = '비밀번호 유출 여부를 확인할 수 없어 로그인을 중단했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signInWithGoogle() => _runProviderLogin(() async {
    final account = await GoogleSignIn.instance.authenticate();
    final authentication = account.authentication;
    final credential = GoogleAuthProvider.credential(
      idToken: authentication.idToken,
    );
    await FirebaseAuth.instance.signInWithCredential(credential);
  });

  Future<void> _signInWithGitHub() => _runProviderLogin(() async {
    final provider = GithubAuthProvider()..addScope('read:user');
    await FirebaseAuth.instance.signInWithProvider(provider);
  });

  Future<void> _runProviderLogin(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      await action();
    } on FirebaseFunctionsException catch (error) {
      if (mounted) setState(() => _message = error.message ?? '패스키를 확인할 수 없습니다.');
    } on FirebaseAuthException catch (error) {
      if (mounted) {
        setState(() => _message = error.message ?? '소셜 로그인에 실패했습니다.');
      }
    } on PlatformException catch (error) {
      if (mounted) {
        setState(() => _message = error.message ?? '소셜 로그인에 실패했습니다.');
      }
    } catch (error) {
      // google_sign_in 7.x의 GoogleSignInException 등 PlatformException이
      // 아닌 예외도 화면에 표시해 앱이 종료되지 않도록 한다.
      if (mounted) setState(() => _message = '소셜 로그인에 실패했습니다: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('복성페이')),
    body: Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Center(child: CircleAvatar(radius: 34,backgroundColor: _pale,child: Icon(Icons.account_balance_rounded,color: _blue,size: 36))),
              const SizedBox(height: 20),
              Text(
                '입금 확인기 로그인',
                style: Theme.of(context).textTheme.headlineSmall,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              const Text(
                '1급 관리자와 입금 확인 담당자만 로그인할 수 있습니다. 자동 충전은 해당 계정으로 등록된 기기에서만 작동합니다.',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: _busy ? null : () => _runProviderLogin(() => _passkey(register:false)),
                icon: const Icon(Icons.fingerprint),
                label: const Text('패스키로 로그인'),
              ),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: _busy ? null : _signInWithGoogle,
                icon: const Icon(Icons.account_circle_outlined),
                label: const Text('Google로 로그인'),
              ),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: _busy ? null : _signInWithGitHub,
                icon: const Icon(Icons.code),
                label: const Text('GitHub로 로그인'),
              ),
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 16),
                child: Row(
                  children: [
                    Expanded(child: Divider()),
                    Padding(
                      padding: EdgeInsets.symmetric(horizontal: 12),
                      child: Text('또는'),
                    ),
                    Expanded(child: Divider()),
                  ],
                ),
              ),
              TextField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                autofillHints: const [AutofillHints.username],
                decoration: const InputDecoration(
                  border: OutlineInputBorder(),
                  labelText: '이메일',
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _password,
                obscureText: true,
                autofillHints: const [AutofillHints.password],
                onSubmitted: (_) => _busy ? null : _login(),
                decoration: const InputDecoration(
                  border: OutlineInputBorder(),
                  labelText: '비밀번호',
                ),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _busy ? null : _login,
                child: Text(_busy ? '로그인 확인 중…' : '로그인'),
              ),
              if (_message != null) ...[
                const SizedBox(height: 12),
                Text(
                  _message!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                  textAlign: TextAlign.center,
                ),
              ],
            ],
          ),
        ),
      ),
    ),
  );
}

enum CollectorAccess { denied, collect }

CollectorAccess collectorAccess(String uid, String id, Map<String, dynamic>? data) {
  if (data == null || (data['uid'] ?? id) != uid || data['status'] != 'active' ||
      data['systemMerchant'] == true) {
    return CollectorAccess.denied;
  }
  return switch (data['role']) {
    'deposit_checker' || 'admin1' || 'admin' => CollectorAccess.collect,
    _ => CollectorAccess.denied,
  };
}

Future<void> _signOutCollector() async {
  try {
    await _channel.invokeMethod<void>('setCollectorSession', null);
  } finally {
    await FirebaseAuth.instance.signOut();
  }
}

class AdminOnlyGate extends StatefulWidget {
  const AdminOnlyGate({super.key, required this.user});

  final User user;

  @override
  State<AdminOnlyGate> createState() => _AdminOnlyGateState();
}

class _AdminOnlyGateState extends State<AdminOnlyGate> {
  bool _loggingOut = false;

  Future<void> _reject() async {
    if (_loggingOut) return;
    _loggingOut = true;
    await _signOutCollector();
  }

  late final _policy = FirebaseFirestore.instance.doc('info/site').snapshots(includeMetadataChanges: true);
  final _users = FirebaseFirestore.instance.collection('users');
  late final _route = _users.doc('_directory').collection('profileIds')
      .doc(widget.user.uid).snapshots(includeMetadataChanges: true);
  Stream<DocumentSnapshot<Map<String, dynamic>>>? _profile;
  String? _profileId;

  Widget _waiting() => const Scaffold(body: Center(child: CircularProgressIndicator()));

  Widget _readError() => Scaffold(body: Center(child: Column(
    mainAxisSize: MainAxisSize.min,
    children: [
      const Text('계정 정보를 확인할 수 없습니다. 연결 상태를 확인하세요.'),
      TextButton(onPressed: _reject, child: const Text('다른 계정으로 로그인')),
    ],
  )));

  @override
  Widget build(BuildContext context) => StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
    stream: _route,
    builder: (context, route) {
      if (route.hasError) return _readError();
      if (!route.hasData || route.data!.metadata.isFromCache) return _waiting();
      final uid = widget.user.uid;
      final id = route.data!.exists ? (route.data!.data()?['profileId']) : uid;
      if (id is! String || id.isEmpty || id.contains('/')) return _readError();
      if (_profileId != id) {
        _profileId = id;
        _profile = _users.doc(id).snapshots(includeMetadataChanges: true);
      }
      return StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
        key: ValueKey(id),
        stream: _profile,
        builder: (context, snapshot) {
          if (snapshot.hasError) return _readError();
          if (!snapshot.hasData || snapshot.data!.metadata.isFromCache) return _waiting();
          final data = snapshot.data!.data();
          final access = collectorAccess(uid, id, data);
          if (access == CollectorAccess.denied) {
            unawaited(_reject());
            return const Scaffold(body: Center(child: Text('입금 확인 권한이 없는 계정입니다.')));
          }
          return StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
            stream: _policy, builder: (context, settings) {
              if (settings.hasError) return _readError();
              if (!settings.hasData || settings.data!.metadata.isFromCache) return _waiting();
              final policy = settings.data!.data()?['operatorAuth'];
              final home = CollectorHome(key: ValueKey(data!['role']), uid: uid,
                email: widget.user.email ?? '', isAdmin: data['role'] != 'deposit_checker');
              if (policy is! Map || policy['enabled'] != true) return home;
              return _OperatorUnlock(key: ValueKey((uid, data['role'], policy['version'])),
                  user: widget.user, child: home);
            },
          );
        },
      );
    },
  );
}

class _OperatorUnlock extends StatefulWidget {
  const _OperatorUnlock({super.key, required this.user, required this.child});
  final User user;
  final Widget child;
  @override
  State<_OperatorUnlock> createState() => _OperatorUnlockState();
}

class _OperatorUnlockState extends State<_OperatorUnlock> {
  final code = TextEditingController();
  bool busy = false, ready = false, email = false, registered = false, loaded = false;
  String? secret, message;

  @override
  void initState() {
    super.initState();
    unawaited(run('status'));
  }

  @override
  void dispose() {
    code.dispose();
    super.dispose();
  }

  Future<void> run(String action) async {
    if (busy) return;
    setState(() { busy = true; message = null; });
    try {
      if (action == 'email') {
        await widget.user.sendEmailVerification();
        message = '받은편지함에서 인증 링크를 확인하세요.';
        return;
      }
      if (action == 'refresh') {
        await widget.user.reload();
        await widget.user.getIdToken(true);
        action = 'status';
      }
      final call = FirebaseFunctions.instanceFor(region:'asia-northeast3').httpsCallable(
        'operatorVerification', options: HttpsCallableOptions(limitedUseAppCheckToken:true));
      final result = await call.call({'action':action, if(action=='verify') 'code':code.text});
      if (!mounted) return;
      final data = result.data as Map;
      if (action == 'status') {
        loaded = true;
        ready = data['required'] == false;
        email = data['verifyEmail'] == true;
        registered = data['registered'] == true;
      } else if (action == 'begin') {
        secret = data['secret'] as String;
      } else if (data['verified'] == true) {
        ready = true;
        secret = null;
      }
    } on FirebaseFunctionsException catch (e) {
      if (e.code == 'failed-precondition') secret = null;
      message = ['invalid-argument','permission-denied','failed-precondition','resource-exhausted'].contains(e.code)
          ? e.message : '인증을 확인할 수 없습니다. 잠시 후 다시 시도하세요.';
    } catch (_) {
      message = '인증을 완료하지 못했습니다. 다시 로그인하세요.';
    } finally {
      if (mounted) {
        code.clear();
        setState(() => busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (ready) return widget.child;
    return Scaffold(appBar: AppBar(title: const Text('운영 계정 추가 인증')),
      body: Center(child: SingleChildScrollView(padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(widget.user.email ?? ''),
          if (busy) const CircularProgressIndicator()
          else if (!loaded) FilledButton(onPressed: ()=>run('status'),child:const Text('다시 확인'))
          else if (email) ...[
            const Text('처음 한 번 이메일 주소를 확인해 주세요.'),
            FilledButton(onPressed: ()=>run('email'),child:const Text('인증 메일 보내기')),
            TextButton(onPressed: ()=>run('refresh'),child:const Text('이메일 확인 완료')),
          ] else if (!registered && secret == null) ...[
            const Text('Google Authenticator 등 인증 앱을 준비하세요. 문자 발송은 없습니다.'),
            FilledButton(onPressed: ()=>run('begin'),child:const Text('인증 앱 등록 시작')),
          ] else ...[
            if (secret != null) ...[
              const Text('5분 안에 인증 앱에 다음 키를 시간 기반으로 등록하세요. 키를 공유하지 마세요.'),
              SelectableText(secret!),
            ],
            TextField(controller:code,keyboardType:TextInputType.number,maxLength:6,
              inputFormatters:[FilteringTextInputFormatter.digitsOnly],
              decoration:const InputDecoration(labelText:'인증 앱의 6자리 코드')),
            FilledButton(onPressed: ()=>run('verify'),child:const Text('인증하기')),
          ],
          if (message != null) Text(message!),
          TextButton(onPressed:busy ? null : _signOutCollector,child:const Text('로그아웃')),
        ]))));
  }
}

class DepositEvent {
  const DepositEvent({
    required this.notificationKey,
    required this.receivedAt,
    required this.packageName,
    required this.amount,
  });

  final String notificationKey;
  final DateTime receivedAt;
  final String packageName;
  final int amount;

  factory DepositEvent.fromMap(Map<dynamic, dynamic> map) => DepositEvent(
    notificationKey: map['notificationKey'] as String? ?? '',
    receivedAt: DateTime.fromMillisecondsSinceEpoch(
      (map['receivedAt'] as num?)?.toInt() ?? 0,
    ),
    packageName: map['sourcePackage'] as String? ?? '',
    amount: (map['amount'] as num?)?.toInt() ?? 0,
  );
}

class CollectorHome extends StatefulWidget {
  const CollectorHome({super.key, required this.email, required this.uid, required this.isAdmin});

  final String uid;
  final bool isAdmin;

  final String email;

  @override
  State<CollectorHome> createState() => _CollectorHomeState();
}

class _CollectorHomeState extends State<CollectorHome>
    with WidgetsBindingObserver {
  bool _creatingKey = false;
  Future<void> _registerKey() async {
    if (_creatingKey) return;
    setState(()=>_creatingKey=true);
    String result;
    try {
      await _passkey(register:true);
      result='패스키가 등록되었습니다. 해제는 웹 내 정보에서 할 수 있습니다.';
    } on FirebaseFunctionsException catch(e) {
      result=e.message ?? '기존 계정으로 다시 로그인한 뒤 시도하세요.';
    } catch (_) {
      result='패스키 등록을 완료하지 못했습니다.';
    }
    if (!mounted) return;
    setState(()=>_creatingKey=false);
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(result)));
  }
  String _packages = '';
  Timer? _pulseTimer;
  int _signalAt = 0;
  bool _canCollect = false;
  bool _notificationAccess = false;
  bool _loading = true;
  String _deviceId = '';
  String _publicKeySpki = '';
  bool _uploading = false;
  List<DepositEvent> _events = const [];
  String? _message;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refresh());
    _pulseTimer = Timer.periodic(const Duration(seconds: 20), (_) async {
      if (!mounted || !_canCollect || WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) return;
      try {
        final status = await _channel.invokeMapMethod<String,dynamic>('status');
        if (mounted) setState(() {
          _signalAt = status?['signalAt'] as int? ?? 0;
          _packages = status?['packages'] as String? ?? '';
          _notificationAccess = status?['notificationAccess'] == true;
        });
      } on PlatformException {
        if (mounted) setState(() => _signalAt = 0);
      }
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pulseTimer?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_refresh());
  }

  Future<void> _refresh() async {
    try {
      final user = FirebaseAuth.instance.currentUser;
      if (!mounted || user == null || user.uid != widget.uid) return;
      final token = await user.getIdTokenResult();
      if (!mounted || FirebaseAuth.instance.currentUser?.uid != widget.uid) return;
      final registered = token.claims?['collector'] == true;
      await _channel.invokeMethod<void>('setCollectorSession', registered ? widget.uid : null);
      if (!mounted) return;
      final status =
          await _channel.invokeMapMethod<String, dynamic>('status') ??
          <String, dynamic>{};
      final rawEvents = registered
          ? await _channel.invokeListMethod<dynamic>('events') ?? <dynamic>[]
          : <dynamic>[];
      if (!mounted) return;
      setState(() {
        _canCollect = registered;
        _notificationAccess = status['notificationAccess'] == true;
        _signalAt = status['signalAt'] as int? ?? 0;
        _deviceId = status['deviceId'] as String? ?? '';
        _publicKeySpki = status['publicKeySpki'] as String? ?? '';
        _packages = status['packages'] as String? ?? '';
        _events = rawEvents.whereType<Map>().map(DepositEvent.fromMap).toList();
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() { _loading = false; _message = '기기 상태를 읽지 못했습니다. 화면을 아래로 당겨 다시 확인하세요.'; });
    }
  }

  Future<void> _openAccessSettings() =>
      _channel.invokeMethod<void>('openNotificationAccessSettings');

  Future<void> _clearEvents() async {
    await _channel.invokeMethod<void>('clearEvents');
    await _refresh();
  }

  Future<void> _uploadPendingEvents() async {
    if (!_canCollect || _uploading || _events.isEmpty) return;
    setState(() => _uploading = true);
    try {
      final callable = FirebaseFunctions.instanceFor(region: 'asia-northeast3')
          .httpsCallable('ingestDepositNotificationV2',
              options: HttpsCallableOptions(timeout: const Duration(seconds: 30)));
      final summary = await uploadDeposits(List<DepositEvent>.of(_events),
          (event) => event.receivedAt, (event) async {
        if (!mounted || FirebaseAuth.instance.currentUser?.uid != widget.uid) {
          throw StateError('로그인 계정이 변경되었습니다.');
        }
        if (event.notificationKey.isEmpty || _deviceId.isEmpty) {
          throw StateError('기기 또는 알림 정보를 확인하세요.');
        }
        final signed = await _channel.invokeMapMethod<String, dynamic>('signEvent', {
          'collectorUid': widget.uid,
          'notificationKey': event.notificationKey,
          'sourcePackage': event.packageName,
          'receivedAt': event.receivedAt.millisecondsSinceEpoch,
          'amount': event.amount,
        });
        if (signed == null) throw StateError('기기 서명을 생성하지 못했습니다.');
        if (!mounted || FirebaseAuth.instance.currentUser?.uid != widget.uid) {
          throw StateError('로그인 계정이 변경되었습니다.');
        }
        final result = await callable.call(<String, dynamic>{
          'collectorUid': widget.uid,
          'event': <String, dynamic>{
            'deviceId': _deviceId,
            'notificationKey': event.notificationKey,
            'sourcePackage': event.packageName,
            'receivedAt': event.receivedAt.millisecondsSinceEpoch,
            'amount': event.amount,
            'nonce': signed['nonce'],
            'signature': signed['signature'],
          },
        });
        final state = (result.data as Map?)?['state'] as String?;
        if (state == 'paid' || state == 'duplicate' || state == 'review_required') {
          if (!mounted || FirebaseAuth.instance.currentUser?.uid != widget.uid) return;
          await _channel.invokeMethod<void>('removeEvent', {
            'notificationKey': event.notificationKey,
            'receivedAt': event.receivedAt.millisecondsSinceEpoch,
            'amount': event.amount,
          });
        } else {
          throw StateError('서버 처리 결과를 확인할 수 없습니다.');
        }
      }, isExpiredError: (error) => error is FirebaseFunctionsException &&
          error.details is Map && error.details['reason'] == 'notification_expired');
      await _refresh();
      if (mounted) {
        setState(() => _message = '서버 전달 ${summary.sent}건 · 기한 경과 ${summary.expired}건 · 재시도 대기 ${summary.retry}건'
          "${summary.retry > 0 ? '\n연결 및 기기 등록 상태를 확인하고 다시 전송하세요.' : ''}");
      }
    } catch (error) {
      if (mounted) setState(() => _message = '서버 전송 실패: $error');
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('복성페이 입금 확인기'),
      actions: [
        IconButton(tooltip:'패스키 등록',icon:const Icon(Icons.fingerprint),
          onPressed:_creatingKey ? null : _registerKey),
        IconButton(
          tooltip: '로그아웃',
          icon: const Icon(Icons.logout),
          onPressed: _signOutCollector,
        ),
      ],
    ),
    body: _loading
        ? const Center(child: CircularProgressIndicator())
        : RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  [if (widget.email.isNotEmpty) widget.email, widget.isAdmin ? '1급 관리자' : '입금 확인 담당자'].join(' · '),
                  style: Theme.of(context).textTheme.labelLarge,
                ),
                const SizedBox(height: 12),
                CollectorStatus(registered: _canCollect,access: _notificationAccess,signalAt: _packages.isEmpty ? 0 : _signalAt),
                const SizedBox(height: 16),
                if (!_canCollect) ...[
                  ListTile(title: const Text('기기 알림 접근 권한'),
                      subtitle: Text(_notificationAccess ? '허용됨' : '허용되지 않음')),
                ] else ...[
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _notificationAccess ? '알림 접근 권한 허용됨' : '알림 접근 권한 필요',
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 8),
                        Text(
                          _notificationAccess
                              ? '설정한 은행 앱의 입금 알림만 이 기기에 기록합니다.'
                              : '아래 버튼에서 이 앱의 알림 접근 권한을 허용하세요.',
                        ),
                        const SizedBox(height: 12),
                        FilledButton.icon(
                          onPressed: _openAccessSettings,
                          icon: const Icon(Icons.notifications_active_outlined),
                          label: const Text('알림 접근 권한 열기'),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Card(child: Padding(padding: const EdgeInsets.all(16), child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Text('등록된 은행 앱',style: TextStyle(fontSize: 18,fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),
                Text(_packages.isEmpty ? '아직 동기화된 은행 앱이 없습니다. 관리자 페이지의 기기 등록을 확인하세요.'
                  : _packages.split(',').map((id) => const {
                      'viva.republica.toss': '토스',
                      'com.nonghyup.nhallonebank': 'NH올원뱅크',
                      'com.kakaobank.channel': '카카오뱅크',
                    }[id] ?? id).join(' · ')),
                const SizedBox(height: 8),
                const Text('관리자가 등록한 은행 앱의 알림만 확인합니다. 은행 앱에서도 입금 알림을 켜 주세요.'),
                ]))),
                const SizedBox(height: 14),
                ],
                Card(child: ExpansionTile(
                  initiallyExpanded: !_canCollect,shape: const Border(),collapsedShape: const Border(),
                  leading: const Icon(Icons.phonelink_setup,color: _blue),
                  title: const Text('기기 등록 정보',style: TextStyle(fontWeight: FontWeight.bold)),
                  childrenPadding: const EdgeInsets.fromLTRB(16,0,16,16),
                  expandedCrossAxisAlignment: CrossAxisAlignment.stretch,children: [
                SelectableText(
                  '기기 ID: ${_deviceId.isEmpty ? '확인 중' : _deviceId}',
                ),
                const SizedBox(height: 4),
                SelectableText(
                  '수집기 공개키(등록용): ${_publicKeySpki.isEmpty ? '확인 중' : _publicKeySpki}',
                ),
                ])),
                const SizedBox(height: 20),
                if (_canCollect) ...[
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        '최근 감지 기록',
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                    ),
                    TextButton(
                      onPressed: _clearEvents,
                      child: const Text('기록 삭제'),
                    ),
                  ],
                ),
                const Text('알림 원문은 저장하지 않으며, 수신 시각·앱·금액·알림 식별값만 기기에 보관합니다.'),
                const SizedBox(height: 8),
                FilledButton.icon(
                  onPressed: _uploading ? null : _uploadPendingEvents,
                  icon: const Icon(Icons.cloud_upload_outlined),
                  label: Text(_uploading ? '서버 전송 중…' : '미전송 알림 다시 보내기'),
                ),
                const SizedBox(height: 8),
                if (_events.isEmpty)
                  const Card(
                    child: Padding(
                      padding: EdgeInsets.all(20),
                      child: Text('감지된 입금 알림이 없습니다.'),
                    ),
                  )
                else
                  ..._events.map(
                    (event) => Card(
                      child: ListTile(
                        leading: const Icon(
                          Icons.account_balance_wallet_outlined,
                        ),
                        title: Text('${event.amount}원 입금${depositExpired(event.receivedAt) ? ' · 기한 경과 (수동 대조)' : ''}'),
                        subtitle: Text(
                          '${event.packageName}\n${_format(event.receivedAt)}',
                        ),
                        isThreeLine: true,
                      ),
                    ),
                  ),
                const SizedBox(height: 16),
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Text(
                      '서버 전송 전, 관리자는 이 화면의 기기 ID·수집기 공개키·은행 앱 package name으로 수집기를 등록해야 합니다. 등록되지 않은 기기는 포인트를 지급할 수 없습니다.',
                    ),
                  ),
                ),
                ],
                if (_message != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    _message!,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.primary,
                    ),
                  ),
                ],
              ],
            ),
          ),
  );

  String _format(DateTime time) =>
      '${time.year.toString().padLeft(4, '0')}-${time.month.toString().padLeft(2, '0')}-${time.day.toString().padLeft(2, '0')} ${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}:${time.second.toString().padLeft(2, '0')}';
}
