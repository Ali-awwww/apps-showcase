import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

interface QrCodeBoxProps {
  url: string;
  appName: string;
  // Cycle 30, item 280: 'apk' (default) encodes the APK download link
  // with the download caption; 'web' encodes the live web version with
  // its own caption + alt — the two boxes must never be confused, so the
  // kind switches BOTH texts, never just the url.
  kind?: 'apk' | 'web';
}

export function QrCodeBox({ url, appName, kind = 'apk' }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [hasError, setHasError] = useState(false);

  const caption =
    kind === 'web'
      ? 'امسح الرمز لفتح نسخة الويب على الهاتف'
      : 'امسح الرمز للتحميل مباشرة على الهاتف';
  const alt =
    kind === 'web'
      ? `رمز QR لفتح نسخة الويب من تطبيق ${appName}`
      : `رمز QR لتحميل تطبيق ${appName}`;

  useEffect(() => {
    let active = true;
    setDataUrl(null);
    setHasError(false);

    // QR library is bundled locally (npm package "qrcode") — no
    // third-party CDN script is loaded for this anymore.
    QRCode.toDataURL(url, {
      width: 176,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#030712',
        light: '#ffffff',
      },
    })
      .then((generatedUrl) => {
        if (active) {
          setDataUrl(generatedUrl);
        }
      })
      .catch(() => {
        if (active) {
          setHasError(true);
        }
      });

    return () => {
      active = false;
    };
  }, [url]);

  if (hasError) {
    return null;
  }

  return (
    <div className="flex flex-col items-center justify-center gap-2 p-3.5 bg-[#071127] border border-sky-400/25 rounded-xl shrink-0">
      <div className="w-[144px] h-[144px] bg-white rounded-lg p-1.5 flex items-center justify-center overflow-hidden">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={alt}
            className="w-full h-full object-contain"
          />
        ) : (
          <span className="text-xs text-slate-600 font-medium">
            جاري توليد الرمز...
          </span>
        )}
      </div>
      <span className="text-xs text-sky-200/90 text-center max-w-[150px] leading-snug">
        {caption}
      </span>
    </div>
  );
}
