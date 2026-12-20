import { useEffect, useRef, useState } from 'react';
import { qrTokenSchema } from '@sipdes/contracts';

type CameraMode = 'qr' | 'selfie';

export function AttendanceCamera({ mode, onQr, onPhoto, onClose }: {
  mode: CameraMode; onQr: (token: string) => void; onPhoto: (photo: Blob) => void; onClose: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const capture = useRef(false);
  const [message, setMessage] = useState('');
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | undefined;
    let scan: number | undefined;
    const preview = video.current!;
    const release = () => {
      window.clearInterval(scan);
      stream?.getTracks().forEach((track) => track.stop());
      preview.srcObject = null;
    };
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMessage('Kamera tidak tersedia. Gunakan browser yang mendukung kamera pada koneksi aman.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: mode === 'qr' ? 'environment' : 'user' }, width: { ideal: 960 }, height: { ideal: 720 } },
          audio: false,
        });
        if (!active) { release(); return; }
        preview.srcObject = stream;
        await preview.play();
        if (!active) return;
        setReady(true);
        if (mode === 'qr') {
          const { default: decodeQR } = await import('qr/decode.js');
          if (!active) return;
          const frame = document.createElement('canvas');
          const context = frame.getContext('2d', { willReadFrequently: true });
          if (!context) throw new Error('Frame capture unavailable.');
          scan = window.setInterval(() => {
            if (!preview.videoWidth) return;
            const scale = Math.min(1, 640 / Math.max(preview.videoWidth, preview.videoHeight));
            const width = Math.round(preview.videoWidth * scale);
            const height = Math.round(preview.videoHeight * scale);
            if (frame.width !== width || frame.height !== height) { frame.width = width; frame.height = height; }
            context.drawImage(preview, 0, 0, width, height);
            try {
              const result = qrTokenSchema.safeParse(decodeQR(context.getImageData(0, 0, width, height)));
              if (result.success) { release(); onQr(result.data); }
              else setMessage('QR terbaca, tetapi kode ini bukan QR presensi SIPDES.');
            } catch {
              // Most video frames do not contain a readable symbol.
            }
          }, 250);
        }
      } catch (failure) {
        release();
        if (active) setMessage(failure instanceof DOMException && failure.name === 'NotAllowedError'
          ? 'Izin kamera ditolak. Izinkan kamera di pengaturan browser, lalu coba lagi.'
          : 'Kamera tidak dapat dibuka. Pastikan perangkat kamera tersedia.');
      }
    }
    void start();
    return () => { active = false; release(); };
  }, [mode, onQr]);

  function takePhoto() {
    const source = video.current;
    if (!source?.videoWidth || capture.current) return;
    const scale = Math.min(1, 1280 / source.videoWidth, 960 / source.videoHeight);
    const frame = document.createElement('canvas');
    frame.width = Math.round(source.videoWidth * scale);
    frame.height = Math.round(source.videoHeight * scale);
    const context = frame.getContext('2d');
    if (!context) return;
    context.drawImage(source, 0, 0, frame.width, frame.height);
    capture.current = true;
    setTaking(true);
    frame.toBlob((photo) => {
      capture.current = false;
      setTaking(false);
      if (!video.current) return;
      if (photo) onPhoto(photo);
      else setMessage('Foto tidak dapat disimpan. Coba ambil ulang.');
    }, 'image/jpeg', 0.84);
  }

  return <section className="attendance-camera" aria-label={mode === 'qr' ? 'Pemindai QR' : 'Kamera swafoto'}>
    <div className="attendance-camera-frame" data-mode={mode}>
      <video ref={video} muted playsInline autoPlay aria-label={mode === 'qr' ? 'Pratinjau pemindai' : 'Pratinjau kamera'} />
    </div>
    {message ? <p role="alert" className="notice error">{message}</p>
      : <p role="status">{ready ? (mode === 'qr' ? 'Arahkan kamera ke QR presensi.' : 'Posisikan wajah di tengah kamera.')
        : 'Menunggu kamera…'}</p>}
    <div className="attendance-actions">
      {mode === 'selfie' && <button type="button" onClick={takePhoto} disabled={!ready || taking}>Ambil foto</button>}
      <button type="button" className="secondary" onClick={onClose}>Tutup kamera</button>
    </div>
  </section>;
}
