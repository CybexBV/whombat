/**
 * The pictures a made-up doorbell camera sends in live view (Home API 2.41), for the demo Home box, tests and the visual
 * harness. Each is an invented 192 × 144 drawing of a garden path, a gate and a porch, made from flat shapes and
 * encoded as a baseline JPEG: no camera, person or real picture anywhere. A visitor with a parcel walks from the gate
 * to the porch and leaves the parcel by the door, so frame after frame differs as a camera's would.
 *
 * A camera's frames are larger than these drawings, and live view comes in 32 KiB pages: each quality pads a drawing
 * with an empty JPEG APP15 segment to a size of its own (`FAKE_CAMERA_FRAME_SIZES`), so `low` sends one or two pages and
 * `medium` three or four, as a real camera's would. Decoders skip the segment, so the picture stays the same.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CameraLiveQuality } from '@whombat/home-api/v2';
import { fromBase64 } from '../svg';

/** The drawings, in the order a visitor comes up the path: quiet, at the gate, halfway, at the porch, parcel left. */
const DRAWINGS: readonly string[] = [
  // quiet: 3715 bytes.
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3',
    'Ojo6Iys/RD84QzQ5OjcBCgoKDQwNGg8PGjclHyU3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3',
    'Nzc3N//AABEIAJAAwAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC',
    'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
    'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq',
    '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy',
    'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF',
    'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA',
    'AhEDEQA/ANTZXrHnBsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlAFDL/3V/wC+v/rV',
    '8wfVhl/7q/8AfX/1qADL/wB1f++v/rUAa+yvpD5UNlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlABsoANlAB',
    'soANlABsoAyMv/dX/vr/AOtXzZ9UGX/ur/31/wDWoAMv/dX/AL6/+tQBv7K+iPlg2UAGygA2UAGygA2UAGygA2UAGygA2UAGygA2',
    'UAGygA2UAGygA2UAGygA2UAGygA2UAGygDAy/wDdX/vr/wCtXzp9SGX/ALq/99f/AFqADL/3V/76/wDrUAdPsr6C58vYNlFwsGyi',
    '4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WMC0s7',
    'u83/AGeFX2Y3fOBjP1+leAot7H0s6kYfEWP7G1P/AJ9V/wC/q0+SRPt6fcz8v/dX/vr/AOtUmp2GyveufMhsouAbKLgGyi4BsouA',
    'bKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgUPCef8AStwA+50P+9XjUup7eK6HQVqc',
    'h59l/wC6v/fX/wBauU9YfN46G4iDT/lDcM8vJXPoBwSPc4969R4jsj5kmg8cWzxTGezeN1XMaq+4SH0zgY//AF+wLVddUBXPjtt4',
    'I04bMHI87knjHO369v8A66+seQFh/HFsLSORbNzcFiHiL4Cj13Y5z9PX2y/bq2wFdfHbZbdpwIJ+UCbGBgdfl55z6UvrHkBYu/HF',
    'tHKBaWbzJtBLO+wgnqMYPT/H603XXRAMsvHEbyxR3ln5anAklR8gH1246Z9/zpKv3QDJvHQ3EQaf8obhnl5K59AOCR7nHvQ8R2QE',
    '0Hji2eKYz2bxuq5jVX3CQ+mcDH/6/YFquuqArnx228EacNmDkedyTxjnb9e3/wBdfWPICw/ji2FpHItm5uCxDxF8BR67sc5+nr7Z',
    'ft1bYCuvjtstu04EE/KBNjAwOvy8859KX1jyAsXfji2jlAtLN5k2glnfYQT1GMHp/j9abrrogGWXjiN5Yo7yz8tTgSSo+QD67cdM',
    '+/50lX7oBk3jobiINP8AlDcM8vJXPoBwSPc496HiOyAmg8cWzxTGezeN1XMaq+4SH0zgY/8A1+wLVddUBXPjtt4I04bMHI87knjH',
    'O369v/rr6x5AWH8cWwtI5Fs3NwWIeIvgKPXdjnP09fbL9urbAV18dtlt2nAgn5QJsYGB1+XnnPpS+seQFi78cW0coFpZvMm0Es77',
    'CCeoxg9P8frTdddEAyy8cRvLFHeWflqcCSVHyAfXbjpn3/Okq/dAWtK1N9O839wsnmY/5aYxjPt715sZcp9DVpe0tqGk+OTqXm7d',
    'NEfl463Gc5z/ALPtW9R8ljio0/aX12M/L/3V/wC+v/rVzHpHHV1nzIUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFABQAUAFA',
    'HY5f+6v/AH1/9auQ+mK9pZQ2W/7NCqb8bvnJzj6/WqlNy3IhTjD4UWMv/dX/AL6/+tUlmCZcyB9vQdM1ufLCCTG/j73v0oAQvmMJ',
    'joetADjLmQPt6DpmgBBJjfx9736UAIXzGEx0PWgBxlzIH29B0zQAgkxv4+979KAEL5jCY6HrQA4y5kD7eg6ZoAq3lxJGR5bbQ+c8',
    'A0HTh6cZ35kWSxMapjv1zQZKnJ2stxxkJkV9vbpmkCpydrLcqXk8sWDG20PnPANM3oUVJXkiwXzGEx0PWg5BxlzIH29B0zQAgkxv',
    '4+979KAEL5jCY6HrQA4y5kD7eg6ZoAQSY38fe9+lACF8xhMdD1oA6DL/AN1f++v/AK1YH1IZf+6v/fX/ANagAy/91f8Avr/61AHO',
    '1ufLhQAUAFABQAUAFABQAUAFAFS//wCWf4/0oOzCdS6CeKlo0p1JPku97gCeKGgp1JPku97lPUeRF+P9KfU0pScoJstUzywoAKAC',
    'gAoAKACgDosv/dX/AL6/+tWB9QGX/ur/AN9f/WoAMv8A3V/76/8ArUAYf2Wb+5+ora6Plg+yzf3P1FF0AfZZv7n6ii6APss39z9R',
    'RdAH2Wb+5+oougD7LN/c/UUXQB9lm/ufqKLoA+yzf3P1FF0AfZZv7n6ii6APss39z9RRdAUdTieLyt64znHP0oudmE6l/wAiUf8A',
    'LM8VJcKlP3dLb9dv+HDyJR/yzPFAQqU/d0tv12/4coapG0flB1K9f6U0a0ZRcFyl77LN/c/UU7o8sPss39z9RRdAH2Wb+5+oougD',
    '7LN/c/UUXQB9lm/ufqKLoA+yzf3P1FF0AfZZv7n6ii6A3Mv/AHV/76/+tWJ9SGX/ALq/99f/AFqADL/3V/76/wDrUAVqs+XCgAoA',
    'KACgAoAKACgAoAKALmk263F6gcZRPnYYznHb88UGtGHNPU6rzF9G/wC+DTPRDzF9G/74NAFHWIBd2hCKxlT5k+Q8+o6f54pGNaHP',
    'HzOXoPPCgAoAKACgAoAKALOX/ur/AN9f/WqD6gMv/dX/AL6/+tQAZf8Aur/31/8AWoArVZ8wFABQAUAFABQAUAFABQAUAdHoEaQW',
    'hkcqrynPJ5wOn9fzoO7DxtG/c0/Nj/56L+dM3DzY/wDnov50AHmx/wDPRfzoA5bVrZbe8by8eW/zLjoPUf57YpHn1ocstNilQZBQ',
    'AUAFABQAUAWcv/dX/vr/AOtUH04Zf+6v/fX/ANagAy/91f8Avr/61AFfFUfMhigAxQAYoAMUAGKADFABigAxQBJbQmeeOJc5dgMg',
    'Zx70xxjzNI7KNFjRUQYVQAB6Cg9JKyshaBhQAUAUtYtPtVm20Zkj+ZeOT6j/AD7UGVaHNE5XFI4AxQAYoAMUAGKADFAFjL/3V/76',
    '/wDrVJ9MGX/ur/31/wDWoAMv/dX/AL6/+tQBBVHzIUAFABQAUAFABQAUAFAGx4etd7yXDqCqjauQDz3/AM+9NHTh4a8xueVH/wA8',
    '1/KmdYeVH/zzX8qADyo/+ea/lQAeVH/zzX8qADyo/wDnmv5UAcxq9p9lu22jEcnzLxwPUf59qk4K0OWRSoMgoAKACgAoAny/91f+',
    '+v8A61SfTBl/7q/99f8A1qADL/3V/wC+v/rUAQVR80FABQAUAFABQAUAFABQB1tlZrbWyR87sZYhjye9M9CEeWNify19W/77NMsP',
    'LX1b/vs0AHlr6t/32aADy19W/wC+zQAeWvq3/fZoAparZC4tGKBjInzLyTn1H+fakzKrDmicxSOEKACgAoAKAJ8v/dX/AL6/+tUn',
    '0oZf+6v/AH1/9agAy/8AdX/vr/61AENM+bCgAoAKACgAoAKACgC9o1sZ71W52x/MT79v1/lTRrRjeR0uxv8Ano35D/CqO0Njf89G',
    '/If4UAGxv+ejfkP8KADY3/PRvyH+FABsb/no35D/AAoANjf89G/If4UAGxv+ejfkP8KAOZ1a0+y3Z2j92/zLx+Y/z7VLOKrDlkUq',
    'RkFABQAUATZf+6v/AH1/9akfSBl/7q/99f8A1qADL/3V/wC+v/rUAQ0z5wKACgAoAKACgAoAKAOi0S2aK08wEBpeTuU9O3f8fxqk',
    'ddGNo37mjiT+8v8A3z/9embBiT+8v/fP/wBegAxJ/eX/AL5/+vQAYk/vL/3z/wDXoAMSf3l/75/+vQAYk/vL/wB8/wD16ADEn95f',
    '++f/AK9AFLVbR7m1OCpdPmXC8n1H+fakzOrDmiczUnEFABQAUATZf+6v/fX/ANakfRhl/wC6v/fX/wBagAy/91f++v8A61AEVM+d',
    'CgAoAKACgAoAKAJbaBridIk6sfyoKjHmdjrFDqoVUQADAAbp+lWdwuZP7q/99f8A1qADMn91f++v/rUAGZP7q/8AfX/1qADMn91f',
    '++v/AK1ABmT+6v8A31/9agAzJ/dX/vr/AOtQAZk/ur/31/8AWoAMyf3V/wC+v/rUAc1qtqba6OFAR/mXHQeo6f54qWcdSHLIpUjM',
    'KACgCXL/AN1f++v/AK1I+iDL/wB1f++v/rUAGX/ur/31/wDWoA//2Q==',
  ].join(''),
  // gate: 3792 bytes.
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3',
    'Ojo6Iys/RD84QzQ5OjcBCgoKDQwNGg8PGjclHyU3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3',
    'Nzc3N//AABEIAJAAwAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC',
    'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
    'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq',
    '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy',
    'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF',
    'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA',
    'AhEDEQA/ANHZXq3PODZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA',
    '2UXAp5f+6v8A31/9avmT6sMv/dX/AL6/+tQAZf8Aur/31/8AWoA1NlfSXPlbBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UX',
    'CwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCxl5f+6v8A31/9avmz6oMv/dX/AL6/+tQAZf8A',
    'ur/31/8AWoA29lfRHy1g2UBYNlAWDZQFg2UBYNlAWDZQFg2UBYNlAWDZQFg2UBYNlAWDZQFg2UBYNlAWDZQFg2UBYNlAWDZQFg2U',
    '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',
  ].join(''),
  // path: 3999 bytes.
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3',
    'Ojo6Iys/RD84QzQ5OjcBCgoKDQwNGg8PGjclHyU3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3',
    'Nzc3N//AABEIAJAAwAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC',
    'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
    'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq',
    '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy',
    'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF',
    'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA',
    'AhEDEQA/AL2yvUuecGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4B',
    'souBWy/91f8Avr/61fNH1YZf+6v/AH1/9agAy/8AdX/vr/61AGhsr6O58sGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi',
    '4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouBn5f+6v/AH1/9avnD6kMv/dX/vr/AOtQAZf+6v8A31/9agDY2V9Dc+Xs',
    'Gyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZRcLBsouFg2UXCwbKLhYNlFwsGyi4WDZ',
    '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',
    'Bl/7q/8AfX/1qADL/wB1f++v/rUAf//Z',
  ].join(''),
  // porch: 4096 bytes.
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3',
    'Ojo6Iys/RD84QzQ5OjcBCgoKDQwNGg8PGjclHyU3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3',
    'Nzc3N//AABEIAJAAwAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC',
    'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
    'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq',
    '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy',
    'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF',
    'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA',
    'AhEDEQA/ALWyvUPPDZQAbKADZQAbKADZQAbKADZQAbKADZQAbKADZQAbKADZQAbKADZQAbKADZQAbKADZQAbKAIsv/dX/vr/AOtX',
    'zR9UGX/ur/31/wDWoAMv/dX/AL6/+tQBd2V9Hc+WDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UX',
    'ANlFwDZRcA2UXANlFwDZRcA2UXApZf8Aur/31/8AWr5w+pDL/wB1f++v/rUAGX/ur/31/wDWoA1dlfQ3Plw2UXANlFwDZRcA2UXA',
    'NlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwMrL/wB1f++v/rV88fUBl/7q/wDfX/1q',
    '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',
  ].join(''),
  // left: 3746 bytes.
  [
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBwgHBgkIBwgKCgkLDRYPDQwMDRsUFRAWIB0iIiAdHx8kKDQsJCYxJx8fLT0tMTU3',
    'Ojo6Iys/RD84QzQ5OjcBCgoKDQwNGg8PGjclHyU3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3',
    'Nzc3N//AABEIAJAAwAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQEC',
    'AwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm',
    'Z2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq',
    '8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIy',
    'gQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF',
    'hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEA',
    'AhEDEQA/AJ9lenc88NlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwDZRcA2UXANlFwD',
    'ZRcBuX/ur/31/wDWr5s+qDL/AN1f++v/AK1ABl/7q/8AfX/1qALOyvornywbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbK',
    'LgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4FbL/wB1f++v/rV86fUhl/7q/wDfX/1qADL/AN1f++v/AK1AGjsr6C58',
    'uGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouAbKLgGyi4BsouBnZf+6v8A31/9',
    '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',
  ].join(''),
];

/** How many different pictures the made-up camera takes before it starts again. */
export const FAKE_CAMERA_FRAME_COUNT = DRAWINGS.length;

/** Each picture's size at each quality, in bytes: 0 is the drawing as it is (one page). */
export const FAKE_CAMERA_FRAME_SIZES: Readonly<Record<CameraLiveQuality, readonly number[]>> = {
  low: [0, 34_500, 0, 38_250, 0],
  medium: [72_000, 96_500, 101_000, 120_250, 84_000],
};

/** APP15 (FF EF): a segment every JPEG decoder skips. Its length counts itself, so it holds at most 65,533 bytes. */
const SEGMENT_MAX = 65_533;

/** The drawing grown to `size` with empty APP15 segments right after the JPEG's first marker; `size` 0 keeps it. */
function padded(drawing: Uint8Array, size: number): Uint8Array {
  if (size <= drawing.length) return drawing;
  const out = new Uint8Array(size);
  out.set(drawing.subarray(0, 2), 0);
  let at = 2;
  let rest = size - drawing.length;
  while (rest > 0) {
    // Each segment is its 4 header bytes and its data; never leave fewer than 4 bytes for the next one.
    let data = Math.min(SEGMENT_MAX, rest - 4);
    if (rest - (data + 4) > 0 && rest - (data + 4) < 4) data -= 4;
    out.set([0xff, 0xef, (data + 2) >> 8, (data + 2) & 0xff], at);
    at += 4 + data;
    rest -= 4 + data;
  }
  out.set(drawing.subarray(2), at);
  return out;
}

export interface FakeCameraFrame {
  /** The whole JPEG. */
  readonly bytes: Uint8Array;
  /** Its SHA-256 in lowercase hex. */
  readonly sha256: string;
}

const made = new Map<string, FakeCameraFrame>();

/** Picture `index` (any whole number; it goes round) at `quality`: the JPEG's bytes and their SHA-256. */
export function fakeCameraFrame(index: number, quality: CameraLiveQuality): FakeCameraFrame {
  const at = ((index % DRAWINGS.length) + DRAWINGS.length) % DRAWINGS.length;
  const key = `${quality}/${at}`;
  const held = made.get(key);
  if (held) return held;
  const drawing = fromBase64(DRAWINGS[at] as string);
  if (!drawing) throw new Error('the made-up camera has no such picture');
  const bytes = padded(drawing, FAKE_CAMERA_FRAME_SIZES[quality][at] ?? 0);
  const frame = { bytes, sha256: bytesToHex(sha256(bytes)) };
  made.set(key, frame);
  return frame;
}
