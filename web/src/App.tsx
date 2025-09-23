import { useEffect, useMemo, useState } from 'react';
import { MicLevelMeter } from './components/MicLevelMeter';
import { AdminPanel } from './components/AdminPanel';
import { useSoundDecoder } from './hooks/useSoundDecoder';
import { getSession, verifyToken } from './api/aat';
import type { SessionResponse } from './api/aat';
import { bytesToBase64 } from './utils/base64';
import './App.css';

type FlowStatus =
  | 'idle'
  | 'preparing'
  | 'listening'
  | 'decoding'
  | 'verifying'
  | 'success'
  | 'error';

const flowStatusMessage: Record<FlowStatus, string> = {
  idle: 'Нажмите «Войти по звуку», когда страница готова слушать.',
  preparing: 'Готовим микрофон и проверяем разрешение…',
  listening: 'Слушаем токен (~12 секунд). Держите телефон на расстоянии 10–30 см.',
  decoding: 'Анализируем акустический сигнал…',
  verifying: 'Подтверждаем токен на сервере EchoPass…',
  success: 'Готово! Перенаправляем в личный кабинет.',
  error: 'Не удалось завершить вход. Попробуйте ещё раз.',
};

const errorMessages: Record<string, string> = {
  bad_length: 'Получен повреждённый токен. Повторите попытку.',
  bad_version: 'Версия токена не поддерживается. Обновите приложение.',
  unknown_kid: 'Профиль не найден. Импортируйте актуальный код.',
  tag: 'Не удалось подтвердить подпись токена.',
  tslot_window: 'Истёк временной слот. Проиграйте токен заново.',
  replay: 'Токен уже использовался. Сформируйте новый звуком из приложения.',
  scope_mismatch: 'Токен выпущен для другого сервиса.',
};

const LISTEN_DURATION_MS = 12_000;

function App() {
  const decoder = useSoundDecoder();
  const [flowStatus, setFlowStatus] = useState<FlowStatus>('idle');
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<'login' | 'admin'>('login');
  const [lastTokenBase64, setLastTokenBase64] = useState<string | null>(null);

  useEffect(() => {
    getSession()
      .then((res) => setSession(res))
      .catch(() => undefined);
  }, []);

  const statusMessage = useMemo(() => {
    if (error) {
      return error;
    }
    return flowStatusMessage[flowStatus];
  }, [flowStatus, error]);

  const resetFlow = () => {
    decoder.release();
    setIsBusy(false);
    setLevel(0);
    setError(null);
    setFlowStatus('idle');
    setLastTokenBase64(null);
  };

  const labelForPrimary = () => {
    if (!isBusy) {
      return 'Войти по звуку';
    }
    switch (flowStatus) {
      case 'preparing':
        return 'Готовим микрофон…';
      case 'listening':
        return 'Идёт прослушивание…';
      case 'decoding':
        return 'Обработка сигнала…';
      case 'verifying':
        return 'Проверяем…';
      default:
        return 'В процессе…';
    }
  };

  const handleStart = async () => {
    if (!decoder.ready) {
      setError(decoder.error ?? 'Модуль GGWave ещё загружается. Попробуйте через секунду.');
      setFlowStatus('error');
      return;
    }
    if (isBusy) return;

    setIsBusy(true);
    setError(null);
    setLastTokenBase64(null);
    setFlowStatus('preparing');

    try {
      setFlowStatus('listening');
      const tokenBytes = await decoder.listen({
        durationMs: LISTEN_DURATION_MS,
        onLevel: setLevel,
      });

      if (!tokenBytes || tokenBytes.length === 0) {
        setFlowStatus('error');
        setError('Токен не был распознан. Повторите попытку.');
        return;
      }

      setFlowStatus('decoding');
      const tokenB64 = bytesToBase64(tokenBytes);
      setLastTokenBase64(tokenB64);

      setFlowStatus('verifying');
      const verify = await verifyToken(tokenB64);
      if (verify.ok) {
        setFlowStatus('success');
        setSession({ ok: true, userId: verify.userId });
      } else {
        setFlowStatus('error');
        setError(errorMessages[verify.err ?? 'bad_length'] ?? 'Ошибка проверки токена.');
      }
    } catch (err) {
      setFlowStatus('error');
      if (err instanceof Error) {
        const message = err.message.includes('Нет данных с микрофона')
          ? 'Микрофон не дал данных. Проверьте разрешения и повторите.'
          : err.message;
        setError(message);
      } else {
        setError(String(err));
      }
    } finally {
      setIsBusy(false);
      setLevel(0);
    }
  };

  const isWaveActive = ['preparing', 'listening', 'decoding', 'verifying'].includes(flowStatus);
  const meterActive = flowStatus === 'listening' && decoder.status === 'listening';

  const renderLogin = () => (
    <main className="app__stage">
      <section className="app__panel">
        <div className="app__panel-left" aria-live="polite">
          <span className="app__badge">EchoPass · passwordless</span>
          <h1 className="app__headline">Авторизация по звуку</h1>
          <p className="app__lead">
            Никаких одноразовых кодов вручную: сайт слушает микрофон 12 секунд, а телефон
            воспроизводит оффлайн-токен одним касанием. После подтверждения сразу открывается сессия.
          </p>

          <div className="app__cta">
            <button
              type="button"
              className="app__primary"
              onClick={handleStart}
              disabled={isBusy}
            >
              {labelForPrimary()}
            </button>
            <button
              type="button"
              className="app__ghost"
              onClick={resetFlow}
              disabled={!isBusy && flowStatus === 'idle'}
            >
              Отменить
            </button>
          </div>

          <div className="app__status">
            <span className="app__status-label">Статус</span>
            <p>{statusMessage}</p>
            <MicLevelMeter level={level} active={meterActive} />
          </div>

          {session?.ok && (
            <div className="app__session">
              Уже авторизованы как <strong>{session.userId}</strong>.
            </div>
          )}

          {lastTokenBase64 && (
            <details className="app__debug">
              <summary>Отладка</summary>
              <div>
                <p>
                  Последний токен (base64):<br />
                  <span>{lastTokenBase64}</span>
                </p>
                <p>
                  GGWave: {decoder.ready ? 'готов' : 'загружается'} · Режим: {decoder.status}
                </p>
              </div>
            </details>
          )}
        </div>

        <aside className="app__panel-right" aria-hidden="true">
          <div className={`app__visual ${isWaveActive ? 'app__visual--active' : ''}`}>
            <div className="app__visual-rings" />
            <div className="app__visual-phone">
              <div className="app__visual-screen" />
              <div className="app__visual-wave" />
            </div>
          </div>
          <ul className="app__tips">
            <li>Браузер слушает микрофон ноутбука около 10–12 секунд.</li>
            <li>Телефон воспроизводит токен — держите его в 10–30 см от микрофона.</li>
            <li>Убедитесь, что громкость медиасигнала включена и поблизости нет сильного шума.</li>
          </ul>
        </aside>
      </section>
    </main>
  );

  return (
    <div className="app">
      <header className="app__header">
        <div className="app__brand">
          <span className="app__logo">EchoPass</span>
          <span className="app__tagline">AAT · offline acoustic login</span>
        </div>
        <nav className="app__nav">
          <button
            type="button"
            className={`app__nav-button ${activeTab === 'login' ? 'app__nav-button--active' : ''}`}
            onClick={() => setActiveTab('login')}
          >
            Вход
          </button>
          <button
            type="button"
            className={`app__nav-button ${activeTab === 'admin' ? 'app__nav-button--active' : ''}`}
            onClick={() => setActiveTab('admin')}
          >
            Администрирование
          </button>
        </nav>
      </header>

      {activeTab === 'login' ? renderLogin() : <AdminPanel />}
    </div>
  );
}

export default App;
