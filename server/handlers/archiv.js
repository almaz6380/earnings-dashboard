import { requireAuth } from '../auth.js';
import { withCors } from '../cors.js';
import { loadManyRaw } from '../store.js';
import { schluesselTage } from '../archiv.js';

// Die älteren Tageswerte (server/archiv.js), so wie der Actions-Lauf sie vorgerechnet hat.
// Der Text geht unverändert hinaus; die App holt ihn nur, wenn sich `archiv.stand` in der
// Zusammenfassung geändert hat, also höchstens einmal am Tag.
export default withCors(requireAuth(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/json; charset=utf-8');
  const [text] = await loadManyRaw([schluesselTage(req.user.id)]);
  return res.status(200).send(text || '{"stand":null}');
}));
