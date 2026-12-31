import { useI18n } from '../i18n';
import { txt as t } from './summary';
import type { Recovery } from './useRecovery';

interface Props {
  recovery: Recovery;
  offer: boolean;
  onRestore: (version: string) => void;
  confirm: (question: string, action: () => void, label: string) => void;
}

function problem(error: unknown) {
  if (error === 'conflict')
    return t(
      '別の画面でコピーが変更されたため、上書きしていません。',
      'The copy changed elsewhere. It was not overwritten.',
      '副本已在别处更改，未覆盖。',
    );
  if (error === 'too_large')
    return t('48 MiBを超えるためコピーできません。', 'Too large to copy (48 MiB limit).', '超过 48 MiB，无法创建副本。');
  return t(
    '復元用コピーを処理できませんでした。ノートを保存してください。',
    'Recovery copy failed. Save the notebook to keep your work.',
    '恢复副本处理失败，请保存笔记。',
  );
}

export default function RecoveryBar({ recovery: r, offer, onRestore, confirm }: Props) {
  const { language } = useI18n();
  const failed = r.state.kind === 'failed';
  const copy = r.on ? null : r.found;
  if (!r.ready || (!r.on && !offer && !copy && !failed)) return null;
  const time = (ms: number) => new Date(ms).toLocaleString(language);
  const askReplace = (go: () => void) =>
    confirm(
      t('既存の復元用コピーを置き換えますか？', 'Replace the existing recovery copy?', '要替换现有的恢复副本吗？'),
      go,
      t('置き換える', 'Replace', '替换'),
    );
  return (
    <section className="bn-recovery" data-testid="bench-recovery" aria-label={t('復元用コピー', 'Recovery copy', '恢复副本')}>
      {(r.on || offer) && (
        <label
          title={t(
            'CSV・設定・メモ・出典・姿勢の点を暗号化せずに保存します。未適用の範囲や動画本体は含みません。',
            'Stores CSV data, settings and notes unencrypted. Excludes unapplied bounds.',
            '以未加密方式保存 CSV、设置和备注，不含未应用的范围。',
          )}
        >
          <input
            type="checkbox"
            checked={r.on}
            disabled={r.checking}
            data-testid="recovery-opt-in"
            onChange={(e) => (e.target.checked ? void r.start(askReplace) : r.leave())}
          />{' '}
          {t(
            'このノートの復元用コピーを端末に自動保存（暗号化なし）',
            'Autosave a recovery copy of this notebook locally (unencrypted)',
            '在此电脑上保留本笔记的恢复副本（未加密）',
          )}
        </label>
      )}
      {r.state.kind === 'pending' && <span>{t('自動保存中…', 'Copy pending…', '等待复制…')}</span>}
      {r.state.kind === 'saved' && (
        <span>
          {t('復元用コピーを保存済み', 'Copied', '已复制')} · {time(r.state.copy.savedAtMs)}
        </span>
      )}
      {r.state.kind === 'failed' && (
        <span className="bn-recovery-error" role="alert">
          {problem(r.state.error)}{' '}
          {(r.on || offer) && (
            <button className="bn-link" disabled={r.checking} onClick={() => r.retry(askReplace)}>
              {t('再試行', 'Try again', '重试')}
            </button>
          )}
        </span>
      )}
      {copy && (
        <span className="bn-recovery-copy">
          {copy.damaged
            ? t('復元用コピーが破損しています', 'The recovery copy is damaged', '恢复副本已损坏')
            : t('復元用コピーあり', 'Recovery copy available', '有可用的恢复副本') + ' · ' + time(copy.savedAtMs)}
          {!copy.damaged && (
            <button className="bn-link" data-testid="recovery-open" disabled={r.checking} onClick={() => onRestore(copy.version)}>
              {t('開く', 'Open', '打开')}
            </button>
          )}
          <button
            className="bn-link"
            data-testid="recovery-delete"
            disabled={r.checking}
            onClick={() =>
              confirm(
                t('復元用コピーを削除しますか？', 'Delete the recovery copy?', '要删除恢复副本吗？'),
                () => void r.discard(copy.version),
                t('削除', 'Delete', '删除'),
              )
            }
          >
            {t('削除', 'Delete', '删除')}
          </button>
        </span>
      )}
    </section>
  );
}
