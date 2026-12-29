import { afterEach, expect, it, vi } from 'vitest';
import { checkPassword, createPasswordWorker, staffPasswordLogin } from '../../public/password-defense.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function attempt(verdict, call) {
  const stop = vi.fn();
  const signIn = vi.fn();
  const field = {value:'synthetic'};
  vi.stubGlobal('location', {pathname:'/bank/reservation/admin.html'});
  vi.stubGlobal('Worker', class {
    terminate = stop;
    postMessage(data) {
      if (data.email) {
        this.onmessage({data:{...data,lookupHashPrefix:'prefix',encryptedUserCredentialsHash:'encrypted'}});
      } else {
        this.onmessage({data:{leaked:verdict}});
      }
    }
  });
  const callable = vi.fn(() => call);
  const result = staffPasswordLogin('auth', 'functions', callable, signIn, {value:'test@example.invalid'}, field);
  return {result, field, stop, signIn, callable};
}

it('only sends blinded fields and authenticates the checked pair once', async () => {
  const call = vi.fn(async () => ({data:{}}));
  const {result, field, stop, signIn, callable} = attempt(false, call);
  await result;
  expect(callable).toHaveBeenCalledWith('functions','checkPasswordExposure',expect.objectContaining({limitedUseAppCheckTokens:true}));
  expect(call).toHaveBeenCalledWith({lookupHashPrefix:'prefix',encryptedUserCredentialsHash:'encrypted'});
  expect(signIn).toHaveBeenCalledExactlyOnceWith('auth','test@example.invalid','synthetic');
  expect(field).toEqual({value:'',disabled:false});
  expect(stop).toHaveBeenCalledOnce();
});

it('prepares a worker without credentials and consumes it once on submission', async () => {
  const stop = vi.fn();
  const post = vi.fn();
  const create = vi.fn();
  vi.stubGlobal('location', {pathname:'/bank/preview/'});
  vi.stubGlobal('Worker', class {
    constructor(url) { create(url); }
    terminate = stop;
    postMessage(data) {
      post(data);
      this.onmessage({data: data.email
        ? {lookupHashPrefix:'prefix', encryptedUserCredentialsHash:'blinded'}
        : {leaked:false}});
    }
  });
  const worker = createPasswordWorker();
  expect(post).not.toHaveBeenCalled();
  await checkPassword({}, () => async () => ({data:{}}), 'test@example.invalid', 'synthetic', worker);
  expect(create).toHaveBeenCalledExactlyOnceWith('/bank/preview/password-check.worker.js');
  expect(post).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
});

it.each([
  [true, async () => ({data:{}}), /유출된/],
  [undefined, async () => ({data:{}}), /확인할 수 없어/],
  [false, async () => {throw Object.assign(Error(),{code:'auth/invalid-credential'});}, /확인할 수 없어/]
])('stops before Firebase authentication on a leak or failed check', async (verdict, call, message) => {
  const {result, field, stop, signIn} = attempt(verdict, call);
  await expect(result).rejects.toThrow(message);
  await expect(result).rejects.toMatchObject({bsCode:verdict?'SEC-22':'SEC-21'});
  expect(signIn).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  expect(field).toEqual({value:'',disabled:false});
});

it('releases the form and the worker after timeout', async () => {
  vi.useFakeTimers();
  const {result, stop, signIn, field} = attempt(false, () => new Promise(() => {}));
  const rejected = expect(result).rejects.toThrow(/확인할 수 없어/);
  await vi.advanceTimersByTimeAsync(18000);
  await rejected;
  await expect(result).rejects.toMatchObject({bsCode:'SEC-23'});
  expect(signIn).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  expect(field.disabled).toBe(false);
});
