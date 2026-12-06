import {
  randomBytes,
  createHash,
  scrypt,
  timingSafeEqual
} from 'node:crypto';

export function randomToken() {
  return randomBytes(32).toString('hex');
}

export function hashToken(token: string) {
  return createHash('sha256')
    .update(token)
    .digest('hex');
}

export function derivePassword(
  password: string,
  salt: string
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      Buffer.from(salt, 'hex'),
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      }
    );
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await derivePassword(password, salt);

  return {
    salt,
    hash: key.toString('hex')
  };
}

export async function verifyPassword(
  password: string,
  salt: string,
  hash: string
) {
  const actual = await derivePassword(password, salt);
  const expected = Buffer.from(hash, 'hex');

  return actual.length === expected.length &&
    timingSafeEqual(actual, expected);
}
