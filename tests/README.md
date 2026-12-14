# Tests des cotes

Ces tests protègent le tri des annonces eBay et le calcul des cotes. Ils ne changent aucune règle : ils vérifient que
le code fait toujours ce qui a été décidé (règle du 12/12/2026 : moyenne des 5 annonces eBay FR conformes les moins
chères, sinon Cardmarket × 1,25).

Ils tournent tout seuls sur GitHub :
- à chaque modification de `assets/js`, `tools` ou `tests` et sur chaque pull request (onglet **Actions**, « Tests des cotes ») ;
- chaque nuit, au début du workflow « Sealed prices » : si un test échoue, aucune cote n'est publiée cette nuit-là.

## Ajouter une annonce mal triée

Quand l'app garde une annonce qui n'aurait pas dû compter (ou l'inverse), ajoute-la dans le bon fichier :

| Fichier | Pour |
|---|---|
| `fixtures/card-listings.json` | une carte (tri de l'app, `assets/js/ebay.js`) |
| `fixtures/sealed-listings.json` | un scellé, par son id du catalogue (app **et** calcul de nuit `tools/build_ebay.py`) |
| `fixtures/ebay-mean.json` | un calcul de moyenne (app et calcul de nuit doivent donner le même résultat) |

Exemple de ligne : `{ "title": "ETB ME03 Méga Évolution Gardevoir FR", "price": 58, "keep": false, "why": "autre extension" }`.

- `keep` : `true` si l'annonce doit compter pour ce produit, `false` sinon.
- `js_keep` / `py_keep` : valeur différente pour l'app seule ou pour le calcul de nuit seul.
- `known_issue` : problème repéré mais pas encore corrigé. Le test est marqué « à corriger » et ne bloque rien ;
  quand le code est corrigé, retirer `known_issue`.

## Lancer les tests sur un ordinateur (facultatif)

```
node --test tests/js/*.test.mjs
python3 -m unittest discover -s tests/py -v
```

## Contrôle qualité de nuit

`tools/check_prices.py` tourne dans « Sealed prices » juste avant l'enregistrement et écrit un résumé dans le run :
- couverture (produits cotés) : une baisse de plus de 5 % **bloque** la publication (l'index d'hier est gardé) ;
- variations : chaque cote qui bouge de plus de 40 % en un jour est listée ; si plus de 10 % des produits bougent
  autant d'un coup, la publication est **bloquée** ;
- fraîcheur : une source (catalogue, Cardmarket, GCC, eBay) pas reconstruite depuis 2 jours fait échouer le run (e-mail).

Après un changement de règle voulu, relancer « Sealed prices » à la main (Run workflow) en cochant `accept_changes`.
