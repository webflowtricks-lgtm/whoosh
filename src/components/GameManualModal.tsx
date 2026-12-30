import React from 'react';
import { RotateCcw, Sword, X } from 'lucide-react';
import { useLanguage } from '../lib/i18n';

interface GameManualModalProps {
  isOpen: boolean;
  onClose: () => void;
  playClickSound: () => void;
  onReplayTutorial?: () => void;
}

function ManualSection({
  number,
  title,
  children,
}: {
  number: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <article className="rounded-2xl border border-slate-700/70 bg-slate-900/80 p-4 sm:p-5">
      <h3 className="mb-3 flex items-center gap-3 text-sm font-black text-white sm:text-base">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-400/10 text-xs font-black text-sky-300">
          {number}
        </span>
        {title}
      </h3>
      {children}
    </article>
  );
}

function ManualList({ children }: { children: React.ReactNode }) {
  return <ul className="space-y-2.5 text-sm leading-6 text-slate-300">{children}</ul>;
}

function ManualScreenshot({
  src,
  alt,
  caption,
}: {
  src: string;
  alt: string;
  caption: string;
}) {
  return (
    <figure className="mx-auto mt-4 w-full max-w-[18rem] rounded-xl border border-slate-700/70 bg-slate-950/60 p-2">
      <img
        src={src}
        alt={alt}
        width={292}
        height={542}
        loading="lazy"
        decoding="async"
        className="mx-auto max-h-80 w-auto max-w-full rounded-lg object-contain sm:max-h-96"
      />
      <figcaption className="mt-2 text-center text-xs leading-5 text-slate-400">
        {caption}
      </figcaption>
    </figure>
  );
}

export default function GameManualModal({
  isOpen,
  onClose,
  playClickSound,
  onReplayTutorial,
}: GameManualModalProps) {
  const { t, language } = useLanguage();

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/80 p-3 sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <section
        className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="battle-manual-title"
        onClick={event => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="rounded-xl border border-sky-400/20 bg-sky-400/10 p-2.5 text-sky-300">
              <Sword className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="battle-manual-title" className="text-base font-black tracking-wide text-white sm:text-lg">
                {t('Guia de combate', 'Combat guide')}
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                {t('Regras essenciais e passos para jogar', 'Essential rules and how to play')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              playClickSound();
              onClose();
            }}
            aria-label={t('Fechar manual', 'Close guide')}
            className="shrink-0 rounded-xl border border-slate-700 bg-slate-800 p-2.5 text-slate-300 transition-colors hover:border-slate-500 hover:bg-slate-700 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="overflow-y-auto p-4 sm:p-6">
          <section className="mb-5 rounded-2xl border border-sky-400/20 bg-gradient-to-br from-sky-500/10 to-blue-500/5 p-4 sm:p-5">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky-300">
              {t('Comece por aqui', 'Start here')}
            </p>
            <p className="mt-2 text-sm leading-6 text-slate-200 sm:text-base">
              {t(
                'Monte uma equipe de 3 ninjas. Em cada fase, escolha as habilidades e os alvos válidos, confira o chakra e finalize para executar suas ações.',
                'Build a team of 3 ninjas. Each phase, choose skills and valid targets, check your chakra, then finish to execute your actions.',
              )}
            </p>
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              {[
                t('1. Monte sua equipe', '1. Build your team'),
                t('2. Planeje as ações', '2. Plan your actions'),
                t('3. Finalize a fase', '3. Finish the phase'),
              ].map(step => (
                <div key={step} className="rounded-xl border border-slate-700/70 bg-slate-950/40 px-3 py-2 text-xs font-bold text-slate-200">
                  {step}
                </div>
              ))}
            </div>
            <ManualScreenshot
              src="/static/img/manual/selecao-equipe.webp"
              alt={t('Tela de seleção com os três ninjas da equipe e o botão para iniciar a batalha.', 'Team selection screen showing the three chosen ninjas and the button to start the battle.')}
              caption={t(
                'Selecione três ninjas e confira sua equipe antes de iniciar a luta.',
                'Select three ninjas and review your team before starting the fight.',
              )}
            />
          </section>

          <div className="grid gap-3 lg:grid-cols-2">
            <ManualSection number="01" title={t('Turnos e tempo', 'Turns and timer')}>
              <ManualList>
                <li>
                  <strong className="text-sky-200">{t('Contra a IA:', 'Against AI:')}</strong>{' '}
                  {t(
                    'a ordem inicial é sorteada. Os dois lados planejam em sequência, e quem começa permanece como líder nas rodadas seguintes.',
                    'the starting order is randomized. Both sides plan in sequence, and the same leader starts each following round.',
                  )}
                </li>
                <li>
                  <strong className="text-sky-200">{t('Online:', 'Online:')}</strong>{' '}
                  {t(
                    'o servidor define o líder no início da partida; ele planeja primeiro em todas as rodadas, seguido pelo outro jogador. O turno só avança após o servidor receber as duas ações.',
                    'the server sets the leader at match start; they plan first every round, followed by the other player. The turn advances only after the server receives both submissions.',
                  )}
                </li>
                <li>
                  {t(
                    'Finalizar envia as ações que você preparou. Sem ações, você passa a fase; as ações não escolhidas não são executadas.',
                    'Finish submits the actions you queued. With no actions, you pass; unselected actions are not executed.',
                  )}
                </li>
                <li>
                  <strong className="text-amber-200">{t('Limite:', 'Timer:')}</strong>{' '}
                  {t(
                    'fora do tutorial, cada fase tem 60 segundos e pode ser passada automaticamente quando o tempo acaba. No online, dois timeouts seguidos do mesmo jogador causam derrota.',
                    'outside the tutorial, each phase has 60 seconds and may be passed automatically when time runs out. Online, two consecutive timeouts by the same player cause a loss.',
                  )}
                </li>
              </ManualList>
              <ManualScreenshot
                src={language === 'en' ? '/static/img/manual/turno-tempo-en.webp' : '/static/img/manual/turno-tempo.webp'}
                alt={t('Painel mostrando o turno, quem está planejando, o tempo restante e o chakra disponível.', 'Panel showing the turn, whose phase it is, the remaining time, and available chakra.')}
                caption={t(
                  'Acompanhe aqui a fase atual, o cronômetro e seu estoque de chakra.',
                  'Check the current phase, timer, and your chakra pool here.',
                )}
              />
            </ManualSection>

            <ManualSection number="02" title={t('Chakra e custos', 'Chakra and costs')}>
              <ManualList>
                <li>
                  <strong className="text-cyan-200">{t('No início:', 'At the start:')}</strong>{' '}
                  {t(
                    'quem planeja primeiro recebe 1 chakra aleatório; quem planeja em seguida recebe 3.',
                    'the first planner receives 1 random chakra; the next planner receives 3.',
                  )}
                </li>
                <li>
                  <strong className="text-cyan-200">{t('Nas rodadas seguintes:', 'Later rounds:')}</strong>{' '}
                  {t(
                    'cada ninja vivo gera 1 chakra para sua equipe. Manter aliados vivos aumenta sua geração.',
                    'each living ninja generates 1 chakra for their team. Keeping allies alive increases your generation.',
                  )}
                </li>
                <li>
                  <span className="font-semibold text-emerald-300">{t('Tai: Taijutsu', 'Tai: Taijutsu')}</span>,{' '}
                  <span className="font-semibold text-blue-300">{t('Nin: Ninjutsu', 'Nin: Ninjutsu')}</span>,{' '}
                  <span className="font-semibold text-violet-300">{t('Gen: Genjutsu', 'Gen: Genjutsu')}</span>{' '}
                  {t('e', 'and')}{' '}
                  <span className="font-semibold text-rose-300">{t('Blood: Kekkei Genkai.', 'Blood: Kekkei Genkai.')}</span>
                </li>
                <li>
                  <strong className="text-cyan-200">{t('Rand:', 'Rand:')}</strong>{' '}
                  {t(
                    'é um custo flexível pago com qualquer tipo disponível, não um quinto tipo de chakra. A troca converte 4 chakras em 1 do tipo escolhido.',
                    'is a flexible cost paid with any available type, not a fifth chakra type. Trading converts 4 chakra into 1 of the chosen type.',
                  )}
                </li>
                <li>
                  {t(
                    'No tutorial, a geração normal fica pausada e cada equipe começa com 10 de cada tipo.',
                    'In the tutorial, normal generation is paused and each team starts with 10 of every type.',
                  )}
                </li>
              </ManualList>
              <ManualScreenshot
                src="/static/img/manual/arena-batalha.webp"
                alt={t('Painel da batalha mostrando as barras de vida, o turno e os quatro tipos de chakra.', 'Battle panel showing health bars, the turn, and the four chakra types.')}
                caption={t(
                  'A arena mostra os tipos e as quantidades de chakra disponíveis.',
                  'The arena shows the available chakra types and amounts.',
                )}
              />
            </ManualSection>

            <ManualSection number="03" title={t('Habilidades e alvos', 'Skills and targets')}>
              <ManualList>
                <li>
                  {t(
                    'Toque em um ninja aliado para abrir as habilidades. Escolha uma habilidade e depois um alvo destacado quando ela exigir um.',
                    'Tap an allied ninja to open their skills. Choose a skill, then a highlighted target when one is required.',
                  )}
                </li>
                <li>
                  <strong className="text-white">{t('Custo:', 'Cost:')}</strong>{' '}
                  {t(
                    'é o chakra necessário. Considere o custo total das ações que pretende enviar.',
                    'is the chakra required. Check the combined cost of the actions you plan to submit.',
                  )}
                </li>
                <li>
                  <strong className="text-white">{t('Recarga e requisitos:', 'Cooldown and requirements:')}</strong>{' '}
                  {t(
                    'recarga mostra quanto falta para reutilizar. Efeitos ativos, habilidades anteriores, limites de uso e outras condições também podem bloquear uma ação.',
                    'cooldown shows how long until reuse. Active effects, previous skills, usage limits, and other conditions can also block an action.',
                  )}
                </li>
                <li>
                  <strong className="text-white">{t('Alvo:', 'Target:')}</strong>{' '}
                  {t(
                    'pode ser um inimigo, aliado, você mesmo ou vários personagens. Efeitos podem mudar os alvos; siga os destaques da arena.',
                    'may be an enemy, ally, yourself, or multiple characters. Effects can change targeting; follow the arena highlights.',
                  )}
                </li>
              </ManualList>
              <ManualScreenshot
                src="/static/img/manual/habilidades-e-alvos.webp"
                alt={t('Janela de habilidades aberta para escolher uma técnica de Naruto.', 'Skills window open to choose one of Naruto’s techniques.')}
                caption={t(
                  'Escolha a habilidade desejada; depois, selecione um alvo válido na arena.',
                  'Choose a skill, then select a valid target in the arena.',
                )}
              />
            </ManualSection>

            <ManualSection number="04" title={t('Efeitos e defesa', 'Effects and defense')}>
              <ManualList>
                <li>
                  <strong className="text-rose-200">{t('Dano e escudo:', 'Damage and shield:')}</strong>{' '}
                  {t(
                    'dano reduz HP; escudo absorve dano antes da vida. Reduções e imunidades variam conforme o efeito.',
                    'damage lowers HP; shields absorb damage before health. Reductions and immunities depend on the effect.',
                  )}
                </li>
                <li>
                  <strong className="text-amber-200">{t('Stun:', 'Stun:')}</strong>{' '}
                  {t(
                    'impede as categorias de habilidade indicadas no efeito; nem todo stun bloqueia tudo.',
                    'blocks the skill categories listed on the effect; not every stun blocks everything.',
                  )}
                </li>
                <li>
                  <strong className="text-fuchsia-200">{t('Dano contínuo:', 'Damage over time:')}</strong>{' '}
                  {t(
                    'queimadura, sangramento, aflição e outros danos contínuos são aplicados quando o conjurador encerra sua fase, respeitando duração e imunidades.',
                    'burn, bleeding, affliction, and other ongoing damage apply when the caster ends their phase, subject to duration and immunity.',
                  )}
                </li>
                <li>
                  {t(
                    'Contra-ataque, reflexão e invulnerabilidade seguem as regras descritas em cada efeito. Toque no ícone do efeito para conferir detalhes.',
                    'Counters, reflection, and invulnerability follow the rules shown on each effect. Tap an effect icon to inspect its details.',
                  )}
                </li>
              </ManualList>
              <ManualScreenshot
                src={language === 'en' ? '/static/img/manual/efeitos-defesa-en.webp' : '/static/img/manual/efeitos-defesa.webp'}
                alt={t('Detalhes de buffs e debuffs ativos, incluindo um atordoamento completo com duração de dois turnos.', 'Active buff and debuff details, including a full stun lasting two turns.')}
                caption={t(
                  'Toque em um efeito para conferir sua descrição e duração.',
                  'Tap an effect to check its description and duration.',
                )}
              />
            </ManualSection>

            <ManualSection number="05" title={t('Leia a arena', 'Read the arena')}>
              <ManualList>
                <li>
                  {t(
                    'Retratos e barras mostram os combatentes e seu HP; os ícones próximos indicam efeitos ativos.',
                    'Portraits and bars show combatants and their HP; nearby icons show active effects.',
                  )}
                </li>
                <li>
                  {t(
                    'O painel central mostra chakra, turno, fase de planejamento e tempo restante.',
                    'The center panel shows chakra, turn, planning phase, and remaining time.',
                  )}
                </li>
                <li>
                  {t(
                    'O log registra ações e resultados já resolvidos, incluindo dano, cura, chakra e efeitos.',
                    'The log records resolved actions and outcomes, including damage, healing, chakra, and effects.',
                  )}
                </li>
                <li>
                  <strong className="text-amber-200">{t('Condição de vitória:', 'Win condition:')}</strong>{' '}
                  {t(
                    'derrote todos os ninjas adversários. Considere efeitos ativos e possíveis ressurreições antes de escolher o próximo alvo.',
                    'defeat all opposing ninjas. Consider active effects and possible revives before choosing your next target.',
                  )}
                </li>
              </ManualList>
              <ManualScreenshot
                src={language === 'en' ? '/static/img/manual/leia-arena-en.webp' : '/static/img/manual/leia-arena.webp'}
                alt={t('Visão da arena com os dois times, barras de vida, efeitos ativos e painel central do turno.', 'Arena view showing both teams, health bars, active effects, and the central turn panel.')}
                caption={t(
                  'Compare os dois times e leia os indicadores antes de escolher sua próxima ação.',
                  'Compare both teams and check the indicators before choosing your next action.',
                )}
              />
            </ManualSection>
          </div>

          {onReplayTutorial && (
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={() => {
                  playClickSound();
                  onClose();
                  onReplayTutorial();
                }}
                className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm font-bold text-slate-200 transition-colors hover:border-sky-400/50 hover:bg-slate-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <RotateCcw className="h-4 w-4" />
                {t('Jogar tutorial novamente', 'Replay tutorial')}
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
