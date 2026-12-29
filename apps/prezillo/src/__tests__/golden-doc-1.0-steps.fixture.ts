// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * FROZEN golden document (prezillo 1.0), a base64 Yjs update. Never regenerate or edit. Content:
 * `m.schema` = 2, slide `v1` (1000 x 500) and
 * - `o`: rects `a` (`pin`, `cf` = x, y) and `b` (opacity 0.5, white, stroke width 3)
 * - `sp`: `s1` on click, with an unknown key `zz` = 7; `s2` automatic after 500 ms
 * - `se` of `s1`: a change of `b` (`xy`, `s.f`, `o` null, with `p`, `at`, `d`, `cv`), `a` flies in, and an
 *   entry with an unknown key format, `s1/@sound`
 * - `se` of `s2`: `a` fades out, `b` has an effect with the unknown code `zz`, and a camera
 */

export const GOLDEN_1_0_STEPS =
	'AQ4BACgBAW0Gc2NoZW1hAX0CKAEBdgJ2MQF2AwRuYW1ldwNPbmUFd2lkdGh9qA8GaGVpZ2h0fbQHCAECdm8BdwJ2MSgBAW8BYQF2BgF0dwFSAnZpdwJ2MQJ4eXUCfQB9AAJ3aHUCfaQBfTIDcGlueAJjZnUCdwF4dwF5KAEBbwFiAXYGAXR3AVICdml3AnYxAnh5dQJ9Cn0UAndodQJ9Hn0oAW98PwAAAAFzdgIBZncHI2ZmZmZmZgJzd30DCAEBcgJ1An0AdwFhdQJ9AHcBYigBAnNwAnMyAXYEAXZ3AnYxAWt8P8AAAARhdXRveAF3fbQHKAECc3ACczEBdgMBdncCdjEBa30BAnp6fQcoAQJzZQRzMS9iAXYFA3NldHYDAnh5dQJ9iAN9pAEBb34Bc3YBAWZ3ByNmZjAwMDABcHUCfQp9FAJhdH2kAQFkfYQOAmN2dwFiKAECc2UHczEvYS94MQF2AwFldwNmbHkBbXcCaW4DZGlydwFsKAECc2UJczEvQHNvdW5kAXYCAWZ3AmYxAmF0fTIoAQJzZQdzMi9hL3gyAXYDAWV3BGZhZGUBbXcDb3V0AmF0fYgDKAECc2UHczIvYi94MwF2AgFldwJ6egFufQIoAQJzZQpzMi9AY2FtZXJhAXYEAWN1An26A329AQF6fQIBcn0KAWR9sBIA'

// vim: ts=4
