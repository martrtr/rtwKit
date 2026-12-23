import { useState } from 'react';
import { Button, Dialog, Status } from '@rintawa/ui';

type Card = {
  name: string;
  summary: string;
  license: string;
  tags: string[];
  changes: string[];
  package: { digest: string };
};
type Listing = { previous: string | null; card: Card | null };
type Props = {
  project: string;
  digest: string;
  name: string;
  version: string;
  blocked: boolean;
  tool: <T>(method: string, args: Record<string, unknown>) => Promise<T>;
  run: (task: () => Promise<unknown>) => Promise<void>;
  t: (english: string, russian: string) => string;
};
export function HubEditor({ project, digest, name, version, blocked, tool, run, t }: Props) {
  const [root, folder] = useState('');
  const [id, identify] = useState('');
  const [listing, load] = useState<Listing>();
  const [confirm, ask] = useState(false);
  const [published, report] = useState('');
  const [dirty, change] = useState(false);
  const args = { root, id, project, digest, previous: listing?.previous };
  const reset = () => {
    load(undefined);
    report('');
    change(false);
  };
  const ready = !dirty && listing?.card?.package.digest === digest;
  return (
    <section className="studio-form">
      <strong>{t('Hub listing', 'Карточка Hub')}</strong>
      <label>
        {t('Local Hub fork', 'Локальная папка форка Hub')}
        <input
          className="rtw-input hub-root"
          value={root}
          onChange={(e) => {
            folder(e.target.value);
            reset();
          }}
        />
      </label>
      <label>
        {t('Publisher / item', 'Автор / название')}
        <input
          className="rtw-input hub-id"
          value={id}
          placeholder="author/item"
          onChange={(e) => {
            identify(e.target.value);
            reset();
          }}
        />
      </label>
      {!listing ? (
        <Button
          disabled={blocked || !root || !id}
          onClick={() => run(async () => load(await tool<Listing>('card', { root, id })))}
        >
          {t('Open or create', 'Открыть или создать')}
        </Button>
      ) : (
        <form
          key={listing.previous}
          className="studio-form"
          onChange={() => change(true)}
          onSubmit={(e) => e.preventDefault()}
        >
          <code>
            {version} · {digest.slice(7, 19)}
          </code>
          <label>
            {t('Display name', 'Название')}
            <input className="rtw-input" required name="name" defaultValue={listing.card?.name ?? name} />
          </label>
          <label>
            {t('Summary', 'Описание')}
            <textarea className="rtw-input" required name="summary" defaultValue={listing.card?.summary} />
          </label>
          <label>
            {t('License', 'Лицензия')}
            <input className="rtw-input" required name="license" defaultValue={listing.card?.license} />
          </label>
          <label>
            {t('Tags, comma separated', 'Теги через запятую')}
            <input className="rtw-input" name="tags" defaultValue={listing.card?.tags.join(', ')} />
          </label>
          <label>
            {t('Release notes', 'Что нового')}
            <textarea className="rtw-input" name="changes" defaultValue={listing.card?.changes.join('\n')} />
          </label>
          <Button
            className="primary"
            disabled={blocked}
            onClick={(e) => {
              const form = e.currentTarget.form!;
              if (!form.reportValidity()) return;
              const data = new FormData(form);
              const read = (key: string) => String(data.get(key)).trim();
              const lines = (key: string, sep: string) =>
                read(key)
                  .split(sep)
                  .map((v) => v.trim())
                  .filter(Boolean);
              const card = {
                name: read('name'),
                version,
                summary: read('summary'),
                license: read('license'),
                tags: lines('tags', ','),
                changes: lines('changes', '\n'),
              };
              void run(async () => {
                load(await tool<Listing>('save', { ...args, card }));
                change(false);
                report('');
              });
            }}
          >
            {t('Check and save locally', 'Проверить и сохранить локально')}
          </Button>
          {ready && (
            <>
              <Status>
                {t(
                  'Card verified. Commit the files on a topic branch in your fork before publishing.',
                  'Карточка проверена. Перед публикацией закоммитьте файлы в отдельной ветке своего форка.',
                )}
              </Status>
              <Button disabled={blocked} onClick={() => ask(true)}>
                {t('Publish…', 'Опубликовать…')}
              </Button>
            </>
          )}
          {published && <pre>{published}</pre>}
        </form>
      )}
      <Dialog open={confirm} title={t('Publish to GitHub?', 'Опубликовать на GitHub?')} onClose={() => ask(false)}>
        <p>
          {t(
            'Push the current branch and open a public pull request in martrtr/rtw-hub.',
            'Отправить текущую ветку и открыть публичный пул-реквест в martrtr/rtw-hub.',
          )}
        </p>
        <code>
          {id} · {digest}
        </code>
        <Button
          disabled={blocked || !ready}
          onClick={() =>
            run(async () => {
              ask(false);
              report((await tool<{ published: string }>('publish', args)).published);
            })
          }
        >
          {t('Push and open PR', 'Отправить и открыть PR')}
        </Button>
      </Dialog>
    </section>
  );
}
