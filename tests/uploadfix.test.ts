import { compressImageFile, uploadTimeoutMs, uploadHttpError, TARGET_IMAGE_BYTES } from '../src/lib/media';
describe('uploadfix', () => {
  test('iterative compression reaches target', async () => {
    const big = new File([new Uint8Array(4*1024*1024)], 'p.png', {type:'image/png'});
    const sizes=[3*1024*1024, 2*1024*1024, 900*1024];
    let i=0; const widths:number[]=[];
    const r=await compressImageFile(big, undefined, {compressInBrowser: async({maxWidth})=>{widths.push(maxWidth); return new Blob([new Uint8Array(sizes[i++])],{type:'image/jpeg'});}});
    expect(r.blob.size).toBeLessThanOrEqual(TARGET_IMAGE_BYTES);
    expect(widths).toEqual([1600,1280,1024]);
  });
  test('small image sent as-is', async () => {
    const small = new File([new Uint8Array(100_000)], 's.jpg', {type:'image/jpeg'});
    const r=await compressImageFile(small);
    expect(r.blob.size).toBe(100_000);
  });
  test('timeout scales, errors Arabic by status', () => {
    expect(uploadTimeoutMs(100_000)).toBe(180_000);
    expect(uploadTimeoutMs(5*1024*1024)).toBeGreaterThan(600_000-1);
    expect(uploadHttpError(401)).toContain('تسجيل الدخول');
    expect(uploadHttpError(502)).toContain('التخزين');
    expect(uploadHttpError(413)).toContain('كبير');
  });
});
