// Post a brief to Discord and/or Telegram when configured.
export async function notify(env, text, fetchImpl = fetch) {
  const sent = [];
  const chunk = text.length > 1900 ? text.slice(0, 1890) + '\n...' : text;
  if (env.DISCORD_WEBHOOK_URL) {
    const res = await fetchImpl(env.DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: chunk }),
    });
    sent.push({ channel: 'discord', ok: res.ok, status: res.status });
  }
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: chunk, disable_web_page_preview: true }),
    });
    sent.push({ channel: 'telegram', ok: res.ok, status: res.status });
  }
  return sent;
}
