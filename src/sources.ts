// References behind the technique checks. Every check names the sources for its *principle*;
// `Basis` says where its pass/warn *limits* come from, so the app never overstates its evidence.

export interface Source {
  short: string;
  title: string;
  url: string;
}

export const SOURCES = {
  everettStart: {
    short: 'Everett, Catalyst Athletics',
    title: 'The Olympic Lift Starting Position: Snatch & Clean',
    url: 'https://www.catalystathletics.com/article/49/The-Olympic-Lift-Starting-Position-Snatch-Clean/',
  },
  everettOver: {
    short: 'Everett, Catalyst Athletics',
    title: 'Staying Over the Bar in the Snatch & Clean: What, Why, How',
    url: 'https://www.catalystathletics.com/article/2238/Staying-Over-the-Bar-in-the-Snatch-Clean-What-Why-How/',
  },
  catalystDip: {
    short: 'Catalyst Athletics',
    title: 'Jerk Dip Depth',
    url: 'https://www.catalystathletics.com/video/1704/Jerk-Dip-Depth/',
  },
  everettNeck: {
    short: 'Everett, Catalyst Athletics',
    title: 'Get it Behind Your Neck: Improving the Snatch and Jerk Overhead Position',
    url: 'https://catalystathletics.com/article/1762/Get-it-Behind-Your-Neck-Improving-the-Snatch-and-Jerk-Overhe',
  },
  everettSnatchOH: {
    short: 'Everett, Performance Menu',
    title: 'The Snatch Overhead Position',
    url: 'https://performancemenu.com/article/465/Greg-Everett',
  },
  everettClean: {
    short: 'Everett, Performance Menu',
    title: 'The Clean: Part 1',
    url: 'https://performancemenu.com/article/364/Greg-Everett',
  },
  nagao2019: {
    short: 'Nagao et al. 2019, Sports 7(6):151',
    title: 'A Biomechanical Comparison of Successful and Unsuccessful Snatch Attempts among Elite Male Weightlifters',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6628121/',
  },
  sandau2020: {
    short: 'Sandau & Granacher 2020, Sports 8(5):59',
    title: 'Effects of the Barbell Load on the Acceleration Phase during the Snatch in Elite Olympic Weightlifting',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7281229/',
  },
  musser2014: {
    short: 'Musser et al. 2014, JSCR',
    title: 'Anthropometry and Barbell Trajectory in the Snatch Lift for Elite Women Weightlifters',
    url: 'https://pubmed.ncbi.nlm.nih.gov/24626138/',
  },
  lake2014: {
    short: 'Lake, Mundy & Comfort 2014, JSCR',
    title: 'Power and Impulse Applied During Push Press Exercise',
    url: 'https://www.researchgate.net/publication/260445884_Power_and_Impulse_Applied_During_Push_Press_Exercise',
  },
  ssPress: {
    short: 'Starting Strength',
    title: 'Critical Technique Elements Part 2: The Press',
    url: 'https://startingstrength.com/article/critical-technique-elements-part-2-the-press',
  },
  iwf: {
    short: 'IWF',
    title: 'The two lifts: competition rules (motionless finish, no press-out)',
    url: 'https://iwf.net/weightlifting_/the-two-lifts/',
  },
} satisfies Record<string, Source>;

export type SourceId = keyof typeof SOURCES;

/** Where a check's pass/warn limits come from. */
export type Basis =
  | 'research' // limit derived from measured data in a study
  | 'rule' // competition rule
  | 'coaching' // a number stated by a coaching authority
  | 'estimate'; // principle is sourced, the number is the app's own estimate

export const BASIS_LABEL: Record<Basis, string> = {
  research: 'limit from research data',
  rule: 'competition rule',
  coaching: 'coaching guideline',
  estimate: 'limit is an app estimate',
};
