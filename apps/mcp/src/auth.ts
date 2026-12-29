/**
 * MCP 認証ガードの純関数(§6.3)。index.ts から切り出してテスト可能化。
 * 一次=共有 secret の定数時間比較 / 二次=Anthropic outbound IP の CIDR allowlist。
 */

/** 定数時間比較(長さ差でも固定ステップ。タイミング攻撃で secret を漏らさない)。 */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** ドット区切り10進の IPv4 を数値にする。それ以外の書式は null。 */
function ipv4ToInt(s: string): number | null {
  const octets = s.split('.');
  if (octets.length !== 4) return null;
  let n = 0;
  for (const o of octets) {
    if (!/^\d{1,3}$/.test(o) || Number(o) > 255) return null;
    n = (n << 8) | Number(o);
  }
  return n >>> 0;
}

/** IPv4 が CIDR(例 160.79.104.0/21)に含まれるか。IPv6 と書式が不正な CIDR は何にも一致しない。 */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  // Number('') は 0 なので、プレフィックス長が空の CIDR が /0(全許可)にならないよう書式から確かめる。
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(cidr);
  if (!m?.[1] || !m[2]) return false;
  const bits = Number(m[2]);
  const ipN = ipv4ToInt(ip);
  const rN = ipv4ToInt(m[1]);
  if (bits > 32 || ipN == null || rN == null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipN & mask) === (rN & mask);
}

/** 送信元 IP が、カンマ区切りの CIDR のどれかに含まれるか。CIDR が未設定なら false。 */
export function isAllowedIp(ip: string, cidrs: string | undefined): boolean {
  return (cidrs ?? '').split(',').some((cidr) => ipv4InCidr(ip, cidr.trim()));
}
