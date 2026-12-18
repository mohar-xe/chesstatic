/**
 * A small, hand-curated opening book.
 *
 * Two things use it:
 *  - `findOpening()` names the opening a game transposed into (deepest known line).
 *  - `bookPlies()` tells the reviewer which plies are still "book", so those
 *    moves are labelled 📖 instead of being graded as if they were invented
 *    over the board.
 *
 * Matching is by SAN prefix with check/mate/annotation marks stripped, so a
 * game that follows a line for N moves matches even when the SAN differs by
 * "+" or "#". Every line is validated by `scripts/smoke.ts`, which replays it
 * through chess.js and fails on an illegal move.
 */

export type OpeningLine = {
  name: string;
  /** SAN moves, White first. */
  moves: string[];
};

export const OPENING_LINES: OpeningLine[] = [
  // ---------------------------------------------------------------- 1.e4 e5
  { name: 'Open Game', moves: ['e4', 'e5'] },
  { name: "King's Knight Opening", moves: ['e4', 'e5', 'Nf3'] },
  { name: 'Open Game', moves: ['e4', 'e5', 'Nf3', 'Nc6'] },
  { name: "Bishop's Opening", moves: ['e4', 'e5', 'Bc4'] },
  { name: 'Vienna Game', moves: ['e4', 'e5', 'Nc3'] },
  { name: 'Vienna Game: Falkbeer Variation', moves: ['e4', 'e5', 'Nc3', 'Nf6', 'f4', 'd5', 'fxe5', 'Nxe4'] },
  { name: 'Ponziani Opening', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'c3'] },
  { name: 'Four Knights Game', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Nc3', 'Nf6'] },
  { name: 'Four Knights Game: Spanish', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Nc3', 'Nf6', 'Bb5', 'Bb4'] },
  { name: "King's Gambit", moves: ['e4', 'e5', 'f4', 'exf4'] },
  { name: "King's Gambit: Kieseritzky", moves: ['e4', 'e5', 'f4', 'exf4', 'Nf3', 'g5', 'h4', 'g4', 'Ne5'] },
  { name: 'Danish Gambit', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4', 'c3', 'dxc3', 'Bc4', 'cxb2', 'Bxb2'] },
  { name: 'Scotch Game', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4'] },
  {
    name: 'Scotch Game: Mieses Variation',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4', 'Nf6', 'Nxc6', 'bxc6', 'e5', 'Qe7', 'Qe2', 'Nd5', 'c4'],
  },
  { name: 'Petrov Defence', moves: ['e4', 'e5', 'Nf3', 'Nf6'] },
  {
    name: 'Petrov Defence: Classical',
    moves: ['e4', 'e5', 'Nf3', 'Nf6', 'Nxe5', 'd6', 'Nf3', 'Nxe4', 'd4', 'd5', 'Bd3', 'Nc6', 'O-O', 'Be7'],
  },
  { name: 'Philidor Defence', moves: ['e4', 'e5', 'Nf3', 'd6'] },
  { name: 'Philidor Defence: Exchange', moves: ['e4', 'e5', 'Nf3', 'd6', 'd4', 'exd4', 'Nxd4', 'Nf6', 'Nc3', 'Be7'] },
  { name: 'Italian Game', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'] },
  { name: 'Italian Game: Giuoco Piano', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'] },
  { name: 'Italian Game: Giuoco Pianissimo', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'd3'] },
  {
    name: 'Italian Game: Giuoco Piano Main Line',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd4', 'exd4', 'cxd4', 'Bb4+', 'Nc3', 'Nxe4'],
  },
  { name: 'Evans Gambit', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'b4'] },
  { name: 'Evans Gambit Accepted', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'b4', 'Bxb4', 'c3', 'Ba5', 'd4'] },
  { name: 'Italian Game: Two Knights Defence', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'] },
  {
    name: 'Two Knights Defence: Main Line',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5', 'Na5', 'Bb5+', 'c6', 'dxc6', 'bxc6'],
  },
  { name: 'Ruy Lopez', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'] },
  { name: 'Ruy Lopez: Morphy Defence', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'] },
  { name: 'Ruy Lopez: Exchange', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Bxc6'] },
  { name: 'Ruy Lopez: Berlin Defence', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6'] },
  {
    name: 'Ruy Lopez: Closed',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O'],
  },

  // ---------------------------------------------------------------- 1.e4 c5
  { name: 'Sicilian Defence', moves: ['e4', 'c5'] },
  { name: 'Sicilian Defence: Alapin', moves: ['e4', 'c5', 'c3'] },
  {
    name: 'Sicilian Defence: Alapin Main Line',
    moves: ['e4', 'c5', 'c3', 'Nf6', 'e5', 'Nd5', 'd4', 'cxd4', 'Nf3', 'Nc6', 'cxd4', 'd6'],
  },
  { name: 'Sicilian Defence: Closed', moves: ['e4', 'c5', 'Nc3'] },
  {
    name: 'Sicilian Defence: Closed Main Line',
    moves: ['e4', 'c5', 'Nc3', 'Nc6', 'g3', 'g6', 'Bg2', 'Bg7', 'd3', 'd6', 'Be3'],
  },
  { name: 'Sicilian Defence: Smith-Morra Gambit', moves: ['e4', 'c5', 'd4', 'cxd4', 'c3'] },
  { name: 'Sicilian Defence: Rossolimo', moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bb5'] },
  {
    name: 'Sicilian Defence: Rossolimo Main Line',
    moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bb5', 'g6', 'O-O', 'Bg7', 'Re1', 'Nf6', 'c3', 'O-O'],
  },
  { name: 'Sicilian Defence: Moscow', moves: ['e4', 'c5', 'Nf3', 'd6', 'Bb5+'] },
  { name: 'Sicilian Defence: Moscow Main Line', moves: ['e4', 'c5', 'Nf3', 'd6', 'Bb5+', 'Bd7', 'Bxd7+', 'Qxd7'] },
  { name: 'Sicilian Defence: Najdorf', moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'] },
  {
    name: 'Sicilian Defence: Najdorf Main Line',
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6', 'Be3', 'e5', 'Nb3', 'Be6'],
  },
  { name: 'Sicilian Defence: Dragon', moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'g6'] },
  {
    name: 'Sicilian Defence: Dragon Main Line',
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'g6', 'Be3', 'Bg7', 'f3', 'O-O', 'Qd2', 'Nc6'],
  },
  {
    name: 'Sicilian Defence: Sveshnikov',
    moves: ['e4', 'c5', 'Nf3', 'Nc6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'e5', 'Ndb5', 'd6'],
  },
  {
    name: 'Sicilian Defence: Sveshnikov Main Line',
    moves: ['e4', 'c5', 'Nf3', 'Nc6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'e5', 'Ndb5', 'd6', 'Bg5', 'a6', 'Na3', 'b5'],
  },
  { name: 'Sicilian Defence: Accelerated Dragon', moves: ['e4', 'c5', 'Nf3', 'Nc6', 'd4', 'cxd4', 'Nxd4', 'g6'] },
  { name: 'Sicilian Defence: Taimanov', moves: ['e4', 'c5', 'Nf3', 'e6', 'd4', 'cxd4', 'Nxd4', 'Nc6'] },
  {
    name: 'Sicilian Defence: Scheveningen',
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'e6'],
  },

  // ---------------------------------------------------------------- 1.e4 e6 / c6 / others
  { name: 'French Defence', moves: ['e4', 'e6'] },
  { name: 'French Defence: Winawer', moves: ['e4', 'e6', 'd4', 'd5', 'Nc3', 'Bb4'] },
  {
    name: 'French Defence: Winawer Main Line',
    moves: ['e4', 'e6', 'd4', 'd5', 'Nc3', 'Bb4', 'e5', 'c5', 'a3', 'Bxc3+', 'bxc3'],
  },
  { name: 'French Defence: Classical', moves: ['e4', 'e6', 'd4', 'd5', 'Nc3', 'Nf6'] },
  { name: 'French Defence: Tarrasch', moves: ['e4', 'e6', 'd4', 'd5', 'Nd2'] },
  { name: 'French Defence: Advance', moves: ['e4', 'e6', 'd4', 'd5', 'e5'] },
  { name: 'French Defence: Exchange', moves: ['e4', 'e6', 'd4', 'd5', 'exd5', 'exd5'] },
  { name: 'French Defence: Rubinstein', moves: ['e4', 'e6', 'd4', 'd5', 'Nc3', 'dxe4', 'Nxe4'] },
  { name: 'Caro-Kann Defence', moves: ['e4', 'c6'] },
  { name: 'Caro-Kann Defence: Classical', moves: ['e4', 'c6', 'd4', 'd5', 'Nc3', 'dxe4', 'Nxe4', 'Bf5'] },
  { name: 'Caro-Kann Defence: Karpov', moves: ['e4', 'c6', 'd4', 'd5', 'Nc3', 'dxe4', 'Nxe4', 'Nd7'] },
  { name: 'Caro-Kann Defence: Advance', moves: ['e4', 'c6', 'd4', 'd5', 'e5'] },
  {
    name: 'Caro-Kann Defence: Advance Main Line',
    moves: ['e4', 'c6', 'd4', 'd5', 'e5', 'Bf5', 'Nf3', 'e6', 'Be2'],
  },
  { name: 'Caro-Kann Defence: Exchange', moves: ['e4', 'c6', 'd4', 'd5', 'exd5', 'cxd5'] },
  { name: 'Caro-Kann Defence: Panov-Botvinnik', moves: ['e4', 'c6', 'd4', 'd5', 'exd5', 'cxd5', 'c4'] },
  { name: 'Caro-Kann Defence: Two Knights', moves: ['e4', 'c6', 'd4', 'd5', 'Nd2'] },
  { name: 'Scandinavian Defence', moves: ['e4', 'd5'] },
  { name: 'Scandinavian Defence: Main Line', moves: ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3'] },
  { name: 'Scandinavian Defence: Modern', moves: ['e4', 'd5', 'exd5', 'Nf6'] },
  { name: 'Alekhine Defence', moves: ['e4', 'Nf6'] },
  { name: 'Alekhine Defence: Modern', moves: ['e4', 'Nf6', 'e5', 'Nd5'] },
  { name: 'Pirc Defence', moves: ['e4', 'd6', 'd4', 'Nf6', 'Nc3', 'g6'] },
  { name: 'Modern Defence', moves: ['e4', 'g6', 'd4', 'Bg7'] },
  { name: 'Nimzowitsch Defence', moves: ['e4', 'Nc6', 'd4', 'd5'] },

  // ---------------------------------------------------------------- 1.d4 d5
  { name: "Queen's Pawn Game", moves: ['d4', 'd5'] },
  { name: "Queen's Gambit", moves: ['d4', 'd5', 'c4'] },
  { name: "Queen's Gambit Declined", moves: ['d4', 'd5', 'c4', 'e6'] },
  {
    name: "Queen's Gambit Declined: Orthodox",
    moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Bg5', 'Be7', 'e3', 'O-O', 'Nf3', 'Nbd7'],
  },
  {
    name: "Queen's Gambit Declined: Classical",
    moves: ['d4', 'd5', 'c4', 'e6', 'Nf3', 'Nf6', 'Bg5', 'Be7', 'e3', 'O-O', 'Nc3', 'Nbd7'],
  },
  { name: "Queen's Gambit Declined: Tarrasch", moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'c5'] },
  {
    name: "Queen's Gambit Declined: Tarrasch Main Line",
    moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'c5', 'cxd5', 'exd5', 'Nf3', 'Nc6', 'g3', 'Nf6', 'Bg2', 'Be7'],
  },
  { name: "Queen's Gambit Declined: Chigorin", moves: ['d4', 'd5', 'c4', 'Nc6'] },
  {
    name: "Queen's Gambit Declined: Chigorin Main Line",
    moves: ['d4', 'd5', 'c4', 'Nc6', 'Nf3', 'Bg4', 'cxd5', 'Bxf3', 'gxf3', 'Qxd5'],
  },
  { name: "Queen's Gambit Accepted", moves: ['d4', 'd5', 'c4', 'dxc4'] },
  {
    name: "Queen's Gambit Accepted: Classical",
    moves: ['d4', 'd5', 'c4', 'dxc4', 'Nf3', 'Nf6', 'e3', 'e6', 'Bxc4', 'c5', 'O-O', 'a6'],
  },
  { name: 'Slav Defence', moves: ['d4', 'd5', 'c4', 'c6'] },
  { name: 'Slav Defence: Exchange', moves: ['d4', 'd5', 'c4', 'c6', 'cxd5', 'cxd5'] },
  {
    name: 'Slav Defence: Main Line',
    moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'Nc3', 'dxc4', 'a4', 'Bf5', 'e3', 'e6', 'Bxc4', 'Bb4'],
  },
  { name: 'Semi-Slav Defence', moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'c6'] },
  {
    name: 'Semi-Slav Defence: Meran',
    moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Nf3', 'c6', 'e3', 'Nbd7', 'Bd3', 'dxc4', 'Bxc4', 'b5'],
  },
  { name: 'Albin Countergambit', moves: ['d4', 'd5', 'c4', 'e5', 'dxe5', 'd4', 'Nf3', 'Nc6'] },
  { name: 'Blackmar-Diemer Gambit', moves: ['d4', 'd5', 'e4', 'dxe4', 'Nc3', 'Nf6', 'f3', 'exf3', 'Nxf3'] },
  { name: 'London System', moves: ['d4', 'd5', 'Nf3', 'Nf6', 'Bf4'] },
  {
    name: 'London System: Main Line',
    moves: ['d4', 'd5', 'Nf3', 'Nf6', 'Bf4', 'e6', 'e3', 'c5', 'c3'],
  },
  { name: 'London System vs Indian', moves: ['d4', 'Nf6', 'Nf3', 'e6', 'Bf4'] },
  { name: 'Colle System', moves: ['d4', 'd5', 'Nf3', 'Nf6', 'e3'] },
  { name: 'Trompowsky Attack', moves: ['d4', 'Nf6', 'Bg5'] },
  {
    name: 'Trompowsky Attack: Main Line',
    moves: ['d4', 'Nf6', 'Bg5', 'e6', 'e4', 'h6', 'Bxf6', 'Qxf6'],
  },

  // ---------------------------------------------------------------- Indian defences
  { name: 'Indian Defence', moves: ['d4', 'Nf6'] },
  { name: 'Nimzo-Indian Defence', moves: ['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4'] },
  {
    name: 'Nimzo-Indian Defence: Rubinstein',
    moves: ['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4', 'e3', 'O-O'],
  },
  { name: "Queen's Indian Defence", moves: ['d4', 'Nf6', 'c4', 'e6', 'Nf3', 'b6'] },
  {
    name: "Queen's Indian Defence: Main Line",
    moves: ['d4', 'Nf6', 'c4', 'e6', 'Nf3', 'b6', 'g3', 'Bb7', 'Bg2', 'Be7', 'O-O'],
  },
  { name: 'Bogo-Indian Defence', moves: ['d4', 'Nf6', 'c4', 'e6', 'Nf3', 'Bb4+'] },
  { name: 'Catalan Opening', moves: ['d4', 'Nf6', 'c4', 'e6', 'g3'] },
  { name: 'Catalan Opening: Closed', moves: ['d4', 'Nf6', 'c4', 'e6', 'g3', 'd5', 'Bg2'] },
  { name: "King's Indian Defence", moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'Bg7', 'e4', 'd6'] },
  {
    name: "King's Indian Defence: Main Line",
    moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'Bg7', 'e4', 'd6', 'Nf3', 'O-O'],
  },
  { name: 'Grünfeld Defence', moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5'] },
  {
    name: 'Grünfeld Defence: Exchange',
    moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5', 'cxd5', 'Nxd5', 'e4', 'Nxc3', 'bxc3'],
  },
  { name: 'Benoni Defence', moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'e6'] },
  {
    name: 'Benoni Defence: Main Line',
    moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'e6', 'Nc3', 'exd5', 'cxd5', 'd6'],
  },
  { name: 'Benko Gambit', moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5'] },
  {
    name: 'Benko Gambit: Accepted',
    moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'bxa6', 'Bxa6'],
  },
  { name: 'Budapest Gambit', moves: ['d4', 'Nf6', 'c4', 'e5'] },
  {
    name: 'Budapest Gambit: Main Line',
    moves: ['d4', 'Nf6', 'c4', 'e5', 'dxe5', 'Ng4', 'Bf4', 'Nc6', 'Nf3', 'Bb4+'],
  },
  { name: 'Dutch Defence', moves: ['d4', 'f5'] },
  {
    name: 'Dutch Defence: Classical',
    moves: ['d4', 'f5', 'g3', 'Nf6', 'Bg2', 'e6', 'Nf3', 'Be7', 'O-O', 'O-O'],
  },
  { name: 'Englund Gambit', moves: ['d4', 'e5'] },

  // ---------------------------------------------------------------- flank openings
  { name: 'English Opening', moves: ['c4'] },
  { name: 'English Opening: Symmetrical', moves: ['c4', 'c5'] },
  {
    name: 'English Opening: Symmetrical Main Line',
    moves: ['c4', 'c5', 'Nf3', 'Nf6', 'd4', 'cxd4', 'Nxd4', 'e6', 'g3', 'Qc7'],
  },
  { name: 'English Opening: Reversed Sicilian', moves: ['c4', 'e5'] },
  { name: 'English Opening: Four Knights', moves: ['c4', 'e5', 'Nc3', 'Nf6', 'Nf3', 'Nc6'] },
  {
    name: 'English Opening: Four Knights Main Line',
    moves: ['c4', 'e5', 'Nc3', 'Nf6', 'Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4', 'Bb4'],
  },
  {
    name: 'English Opening: Reversed Sicilian Main Line',
    moves: ['c4', 'e5', 'Nc3', 'Nf6', 'Nf3', 'Nc6', 'g3', 'd5', 'cxd5', 'Nxd5', 'Bg2', 'Nb6'],
  },
  { name: 'Réti Opening', moves: ['Nf3', 'd5', 'c4'] },
  {
    name: 'Réti Opening: Main Line',
    moves: ['Nf3', 'd5', 'c4', 'e6', 'g3', 'Nf6', 'Bg2', 'Be7', 'O-O', 'O-O'],
  },
  { name: "King's Indian Attack", moves: ['Nf3', 'd5', 'g3'] },
  {
    name: "King's Indian Attack: Main Line",
    moves: ['Nf3', 'd5', 'g3', 'Nf6', 'Bg2', 'g6', 'O-O', 'Bg7', 'd3', 'O-O'],
  },
  { name: 'Benko Opening', moves: ['g3'] },
  { name: 'Nimzo-Larsen Attack', moves: ['b3'] },
  { name: 'Nimzo-Larsen Attack: Main Line', moves: ['b3', 'e5', 'Bb2', 'Nc6', 'e3', 'Nf6', 'Bb5'] },
  { name: "Bird's Opening", moves: ['f4'] },
  {
    name: "Bird's Opening: Main Line",
    moves: ['f4', 'd5', 'Nf3', 'g6', 'e3', 'Bg7', 'Be2', 'Nf6', 'O-O', 'O-O'],
  },
];

/** Strip check/mate/annotation marks so book matching is robust. */
export function normalizeSan(san: string): string {
  return san
    .trim()
    .replace(/[+#!?]+$/g, '')
    .replace(/^0-0-0$/, 'O-O-O')
    .replace(/^0-0$/, 'O-O');
}

export type OpeningMatch = {
  /** Longest line that the game follows completely (or the deepest prefix's line for 1-ply games). */
  name: string;
  /** Plies known to the book (longest common prefix with any line) — book move cutoff. */
  plies: number;
  /** Length of the fully-followed line that supplied `name`. */
  namePlies: number;
};

/**
 * Identify the opening of a game.
 *
 * `plies` is the book depth: the longest common prefix with any known line.
 * `name` comes from the longest line the game follows *completely*, so a game
 * that plays 1.e4 e5 2.Nf3 d6 3.d4 Bg4 is named "Philidor Defence" and not
 * "Philidor Defence: Exchange" just because it shares five plies with it.
 */
export function findOpening(sans: string[]): OpeningMatch | null {
  if (sans.length === 0) return null;
  let bestPrefix = 0;
  let prefixName = '';
  let name = '';
  let namePlies = 0;

  for (const line of OPENING_LINES) {
    let common = 0;
    while (
      common < line.moves.length &&
      common < sans.length &&
      normalizeSan(line.moves[common]) === normalizeSan(sans[common])
    ) {
      common += 1;
    }
    if (common > bestPrefix) {
      bestPrefix = common;
      prefixName = line.name;
    }
    if (common === line.moves.length && common > namePlies) {
      namePlies = common;
      name = line.name;
    }
  }

  if (bestPrefix === 0) return null;
  return { name: name || prefixName, plies: bestPrefix, namePlies };
}

/** Number of opening plies still inside the book (0 when out on move 1). */
export function bookPlies(sans: string[]): number {
  return findOpening(sans)?.plies ?? 0;
}
