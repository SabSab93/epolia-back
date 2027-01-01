import { AppError } from '@/errors/app-error';
import {
  assertMaxLength,
  assertPhone,
  assertTextLimits,
} from '@/validation/input-limits';

describe('input limits', () => {
  it.each(['\0abc', 'a\0b', 'abc\0', '\0', 'a\0b\0c'])(
    'rejects NUL in %j',
    (text) => {
      expect(() => assertTextLimits(text, 'title')).toThrow(
        'title must not contain NUL',
      );
    },
  );

  it('allows ordinary text, including a literal backslash escape', () => {
    expect(() =>
      assertTextLimits('Été 🌞\n\\u0000', 'title', 100),
    ).not.toThrow();
  });

  it('accepts a text at the maximum length', () => {
    expect(() => assertMaxLength('a'.repeat(10), 'title', 10)).not.toThrow();
  });

  it('counts surrounding spaces, so padding cannot get past the limit', () => {
    expect(() => assertMaxLength(`${'a'.repeat(10)} `, 'password', 10)).toThrow(
      'password must be at most 10 characters',
    );
  });

  it('refuses a text over the maximum length', () => {
    expect(() => assertMaxLength('a'.repeat(11), 'title', 10)).toThrow(
      new AppError(
        400,
        'VALIDATION_ERROR',
        'title must be at most 10 characters',
      ),
    );
  });

  it('ignores values that are not strings', () => {
    expect(() => assertMaxLength(undefined, 'title', 10)).not.toThrow();
    expect(() => assertMaxLength(null, 'title', 10)).not.toThrow();
  });

  it.each([
    '+33612345678',
    '06 12 34 56 78',
    '06.12.34.56.78',
    '06-12-34-56-78',
  ])('accepts the phone number %s', (phone) => {
    expect(() => assertPhone(phone)).not.toThrow();
  });

  it.each([
    'abc',
    '12',
    '+33 6 12 34 56 78 90 12 34',
    '06 12 34 56 78 ',
    '<script>',
  ])('refuses the phone number %j', (phone) => {
    expect(() => assertPhone(phone)).toThrow('phone is invalid');
  });
});
