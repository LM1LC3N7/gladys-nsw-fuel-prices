# NSW Fuel Prices (non officiel)

Les prix des carburants de Nouvelle-Galles du Sud (et de Tasmanie) dans Gladys : les prix des stations que vous
suivez, et le prix le plus bas de chaque carburant autour d'un point. Lus dans **NSW FuelCheck** avec la Fuel API
d'API.NSW.

> Source : NSW FuelCheck, gouvernement de Nouvelle-Galles du Sud (Department of Customer Service), via la Fuel API
> d'API.NSW. Cette intégration est sans lien avec le gouvernement de Nouvelle-Galles du Sud et n'est pas approuvée par
> lui. Prix tels que déclarés par les stations : vérifiez le prix à la pompe.

Cette intégration n'a jamais été testée avec une vraie clé : elle suit la documentation d'API.NSW, et ses tests
jouent une Fuel API scriptée.

## Ce qu'il faut

Un compte API.NSW gratuit : inscrivez-vous sur https://api.nsw.gov.au, créez une application, abonnez-la à la **Fuel
API** (offre gratuite) et copiez sa **clé d'API** et son **secret d'API**. Tous deux sont gardés par Gladys dans sa
base, jamais réaffichés, et envoyés seulement à api.onegov.nsw.gov.au.

Codes des stations : cherchez une station sur https://www.fuelcheck.nsw.gov.au ; son code est le code de station
FuelCheck. Une station de Tasmanie s'écrit `TAS:code` et demande la région « Nouvelle-Galles du Sud et Tasmanie ».

## Configuration

| Champ                   | Sens                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| Clé d'API, secret d'API | De votre application API.NSW abonnée à la Fuel API (obligatoires).                              |
| Région                  | Nouvelle-Galles du Sud seule (par défaut), ou Nouvelle-Galles du Sud et Tasmanie.               |
| Carburants              | Codes FuelCheck, 6 au plus : E10, U91, P95, P98, DL, PDL, E85, B20, LPG... Vide : E10, U91, DL. |
| Stations suivies        | Codes de stations, 10 au plus ; chacune devient un appareil avec un prix par carburant.         |
| Intervalle de lecture   | 1 à 24 heures (1 par défaut).                                                                   |
| Le moins cher autour    | Latitude, longitude et rayon (1 à 50 km, 5 par défaut) d'un cercle ; facultatif.                |

## Appareils

- **Un appareil par station suivie** (au nom FuelCheck une fois lu) : un prix par carburant, en dollars australiens
  par litre (1.899 pour 189,9 c/L). Un prix de plus de 30 jours, absurde ou sans heure n'est pas publié : inconnu,
  jamais 0.
- **Carburant le moins cher autour** (si un cercle est défini) : pour chaque carburant, le prix le plus bas mis à jour
  depuis 7 jours dans le cercle, et la station qui l'affiche (enseigne, nom, adresse, distance). À égalité, la station
  la plus proche.

Une valeur est publiée quand la station a changé son prix ou l'a confirmé (nouvelle heure FuelCheck).

## Quota : 2 500 appels par mois

L'offre gratuite permet 2 500 appels par mois, appel du jeton compris. L'intégration :

- lit **tous les prix en un appel** par intervalle, quel que soit le nombre de stations, une fois
  par heure au plus (un essai de plus dans le même tour seulement quand un jeton gardé d'avant est refusé) ; le jeton (environ 12 heures) est réutilisé, soit environ 800 appels par mois à 1 heure ;
- compte ses appels dans `/data`, par mois civil de Sydney, avant le départ de chaque appel, et **s'arrête à 2 300**
  jusqu'au premier jour du mois suivant (une marge pour les autres usages de la même clé, qu'elle ne voit pas) ;
- ne lit jamais plus tôt (tant que `/data` peut être écrit ; l'état dit le contraire) après un redémarrage, une reconnexion, une configuration enregistrée (les prix lus depuis
  moins de 2 heures resservent sans appel) ou un appui sur le bouton de test ;
- met tous les appels en pause après un 429 (Retry-After respecté), un 5xx ou une autre réponse inattendue : 15 ou
  30 minutes, doublées à chaque fois, 6 heures au plus.

## Clé refusée

Quand API.NSW refuse la clé ou le secret (`invalid_client` au jeton), plus rien n'est envoyé : l'état le dit et
l'intégration attend de nouveaux identifiants, ou un appui sur **Voir la dernière lecture / réessayer la clé** (un
essai par appui). Un jeton refusé sur l'appel des prix n'est pas un refus de la clé : un nouveau jeton, un essai de
plus, puis une pause.

## État et bouton de test

L'état donne l'heure de la dernière lecture, les stations introuvables ou sans prix actuel, les appels comptés ce
mois-ci et la prochaine lecture. Le bouton de test montre la même chose ; il n'appelle l'API que pour réessayer des
identifiants refusés.

## Vie privée

La clé, le secret et le jeton n'apparaissent jamais dans les journaux, l'état ni `/data`. Le centre du cercle n'est
jamais journalisé. `/data` garde l'heure de la dernière lecture, le compte des appels, une pause, les noms des
stations et ce qui a été publié ; une clé refusée n'y est gardée que sous deux empreintes salées de 8 bits.
