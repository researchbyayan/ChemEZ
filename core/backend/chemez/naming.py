"""The Diagram Quiz: ChemEZ draws a compound and the learner names it.

Every structure and name below is written by hand and tested against RDKit and the local compound
reference, so the quiz needs no AI service and no internet. Drawing runs in the chemistry worker.
"""
import random
import re
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .mastery import record_quiz_result
from .study import account_db


@dataclass(frozen=True)
class Compound:
    smiles: str
    name: str
    also: tuple[str, ...]    # other correct IUPAC names
    common: tuple[str, ...]  # everyday names, which this quiz does not accept
    reason: str


# Lines are: SMILES | name | other correct names; ... | everyday names; ... | how the name is built
_BANK = {
    'alkanes': ('Alkanes', '''
CCC | propane | | | Three carbons in a row give "prop", and only single bonds give "ane".
CCCC | butane | | n-butane | Four carbons in a row give "but", and only single bonds give "ane".
CC(C)C | 2-methylpropane | methylpropane; isobutane | | The longest chain has three carbons (propane), with a methyl group on carbon 2.
CCCCC | pentane | | n-pentane | Five carbons in a row give "pent", and only single bonds give "ane".
CCC(C)C | 2-methylbutane | methylbutane; isopentane | | The longest chain has four carbons (butane). Numbering from the nearer end puts the methyl group on carbon 2.
CC(C)(C)C | 2,2-dimethylpropane | dimethylpropane; neopentane | | The longest chain has three carbons, with two methyl groups on carbon 2. Each one needs its own number.
CCCCCC | hexane | | n-hexane | Six carbons in a row give "hex", and only single bonds give "ane".
CCCC(C)C | 2-methylpentane | | isohexane | The longest chain has five carbons. Number from the end that gives the methyl group 2, not 4.
CCC(C)CC | 3-methylpentane | | | The longest chain has five carbons, with a methyl group on the middle carbon, number 3.
CC(C)C(C)C | 2,3-dimethylbutane | | | The longest chain has four carbons, with methyl groups on carbons 2 and 3.
CCC(C)(C)C | 2,2-dimethylbutane | | neohexane | The longest chain has four carbons. Both methyl groups are on carbon 2, so the 2 is written twice.
CCC(CC)CC | 3-ethylpentane | | | Every route through the middle gives five carbons, which leaves an ethyl group on carbon 3.
CC(C)CC(C)(C)C | 2,2,4-trimethylpentane | | isooctane | The longest chain has five carbons. Numbers 2,2,4 are lower than 2,4,4, so count from the crowded end.
C1CCCC1 | cyclopentane | | | Five carbons joined in a ring: "cyclo" and "pentane".
C1CCCCC1 | cyclohexane | | | Six carbons joined in a ring: "cyclo" and "hexane".
CC1CCCCC1 | methylcyclohexane | 1-methylcyclohexane | | The six-carbon ring is the parent. One group on a ring needs no number.
'''),
    'alkenes': ('Alkenes and alkynes', '''
C=C | ethene | ethylene | | Two carbons give "eth", and a double bond gives "ene".
CC=C | propene | prop-1-ene | propylene | Three carbons with a double bond. It can only start at carbon 1, so the number may be left out.
CCC=C | but-1-ene | | | Four carbons with a double bond that starts at carbon 1.
C/C=C/C | (E)-but-2-ene | trans-but-2-ene | | The double bond starts at carbon 2. The methyl groups are on opposite sides, which is E.
C/C=C\\C | (Z)-but-2-ene | cis-but-2-ene | | The double bond starts at carbon 2. The methyl groups are on the same side, which is Z.
CC(C)=C | 2-methylpropene | 2-methylprop-1-ene; methylpropene | isobutene; isobutylene | The longest chain with the double bond has three carbons, with a methyl group on carbon 2.
CCCC=C | pent-1-ene | | | Five carbons with a double bond that starts at carbon 1.
CC/C=C/C | (E)-pent-2-ene | trans-pent-2-ene | | The double bond starts at carbon 2. The ethyl and methyl groups are on opposite sides, which is E.
CC/C=C\\C | (Z)-pent-2-ene | cis-pent-2-ene | | The double bond starts at carbon 2. The ethyl and methyl groups are on the same side, which is Z.
CC(C)C=C | 3-methylbut-1-ene | | | The double bond gets the lowest number, 1, which puts the methyl group on carbon 3.
CC=C(C)C | 2-methylbut-2-ene | | | Four carbons with a double bond from carbon 2. Counting from the other end would put the methyl group on carbon 3.
C1=CCCCC1 | cyclohexene | cyclohex-1-ene | | A six-carbon ring with one double bond. The ring is numbered from it, so no number is needed.
CC1=CCCCC1 | 1-methylcyclohexene | 1-methylcyclohex-1-ene | | The double bond takes carbons 1 and 2 of the ring, and the methyl group is on carbon 1.
C=CC=C | buta-1,3-diene | | butadiene | Four carbons with two double bonds ("diene") that start at carbons 1 and 3.
C=C(C)C=C | 2-methylbuta-1,3-diene | isoprene | | Four carbons with double bonds from 1 and 3, and a methyl group on carbon 2.
C#C | ethyne | acetylene | | Two carbons give "eth", and a triple bond gives "yne".
CC#C | propyne | prop-1-yne | methylacetylene | Three carbons with a triple bond. It can only start at carbon 1.
CCC#C | but-1-yne | | | Four carbons with a triple bond that starts at carbon 1.
CC#CC | but-2-yne | | dimethylacetylene | Four carbons with a triple bond that starts at carbon 2.
'''),
    'alcohols': ('Alcohols and ethers', '''
CO | methanol | methyl alcohol | wood alcohol | One carbon gives "methan", and an OH group gives "ol".
CCO | ethanol | ethan-1-ol; ethyl alcohol | alcohol | Two carbons give "ethan", and an OH group gives "ol".
CCCO | propan-1-ol | propyl alcohol | n-propanol | Three carbons with the OH group on carbon 1.
CC(C)O | propan-2-ol | isopropyl alcohol | isopropanol | Three carbons with the OH group on carbon 2.
CCCCO | butan-1-ol | butyl alcohol | n-butanol | Four carbons with the OH group on carbon 1.
CCC(C)O | butan-2-ol | sec-butyl alcohol | sec-butanol | Four carbons. Number from the end that gives the OH group 2, not 3.
CC(C)CO | 2-methylpropan-1-ol | isobutyl alcohol | isobutanol | The OH group gets the lowest number, 1, which puts the methyl group on carbon 2.
CC(C)(C)O | 2-methylpropan-2-ol | tert-butyl alcohol | tert-butanol | The longest chain has three carbons, with the OH group and a methyl group both on carbon 2.
CC(C)CCO | 3-methylbutan-1-ol | | isoamyl alcohol; isopentyl alcohol | Number from the OH end. That puts the methyl group on carbon 3.
CC(C)C(C)O | 3-methylbutan-2-ol | | | The OH group gets the lower number, 2, which puts the methyl group on carbon 3.
OC1CCCCC1 | cyclohexanol | cyclohexan-1-ol | | A six-carbon ring with an OH group. The OH is on carbon 1, so no number is needed.
C=CCO | prop-2-en-1-ol | allyl alcohol | | The OH group matters more than the double bond, so numbering starts from its end.
OCCO | ethane-1,2-diol | | ethylene glycol | Two OH groups give "diol". Keep the final e of ethane before "diol".
OCC(O)CO | propane-1,2,3-triol | glycerol | glycerin; glycerine | Three OH groups give "triol", one on each of the three carbons.
COC | methoxymethane | dimethyl ether | | The oxygen joins two one-carbon groups: methoxy on methane.
CCOC | methoxyethane | ethyl methyl ether | methyl ethyl ether | The longer side is the parent (ethane), and the shorter side with the oxygen is methoxy.
CCOCC | ethoxyethane | diethyl ether | ether | Both sides have two carbons: an ethoxy group on ethane.
COC(C)C | 2-methoxypropane | isopropyl methyl ether; methyl propan-2-yl ether | methyl isopropyl ether | The three-carbon side is the parent, with a methoxy group on carbon 2.
COC(C)(C)C | 2-methoxy-2-methylpropane | tert-butyl methyl ether | methyl tert-butyl ether; mtbe | The parent is propane. Methoxy and methyl are both on carbon 2 and go in alphabetical order.
'''),
    'carbonyls': ('Aldehydes and ketones', '''
C=O | methanal | formaldehyde | | One carbon with a CHO group gives "methanal".
CC=O | ethanal | acetaldehyde | | Two carbons including the CHO carbon give "ethanal".
CCC=O | propanal | propionaldehyde | | Three carbons including the CHO carbon, which is always carbon 1.
CCCC=O | butanal | butyraldehyde | | Four carbons including the CHO carbon, which is always carbon 1.
CC(C)C=O | 2-methylpropanal | methylpropanal | isobutyraldehyde | The CHO carbon is number 1, so the methyl group is on carbon 2.
CC(C)CC=O | 3-methylbutanal | | isovaleraldehyde | The CHO carbon is number 1, so the methyl group is on carbon 3.
C=CC=O | prop-2-enal | propenal; acrylaldehyde | acrolein | The CHO carbon is number 1, so the double bond starts at carbon 2.
CC(C)=O | propan-2-one | propanone; acetone; dimethyl ketone | | Three carbons with C=O in the middle, on carbon 2.
CCC(C)=O | butan-2-one | butanone; ethyl methyl ketone | methyl ethyl ketone; mek | Four carbons. Number from the end that gives the C=O carbon 2, not 3.
CCCC(C)=O | pentan-2-one | methyl propyl ketone | | Five carbons with the C=O on carbon 2.
CCC(=O)CC | pentan-3-one | diethyl ketone | | Five carbons with the C=O on the middle carbon, number 3.
CC(=O)C(C)C | 3-methylbutan-2-one | | methyl isopropyl ketone | The C=O gets the lower number, 2, which puts the methyl group on carbon 3.
CCCCC(C)=O | hexan-2-one | butyl methyl ketone | methyl butyl ketone | Six carbons with the C=O on carbon 2.
CC(=O)C=C | but-3-en-2-one | | methyl vinyl ketone | The C=O matters more than the double bond, so it gets the lower number.
CC(=O)CC(C)=O | pentane-2,4-dione | | acetylacetone | Two C=O groups give "dione", on carbons 2 and 4. Keep the final e of pentane.
O=C1CCCC1 | cyclopentanone | cyclopentan-1-one | | A five-carbon ring with C=O. The C=O is carbon 1, so no number is needed.
O=C1CCCCC1 | cyclohexanone | cyclohexan-1-one | | A six-carbon ring with C=O. The C=O is carbon 1, so no number is needed.
O=Cc1ccccc1 | benzaldehyde | benzenecarbaldehyde | | A CHO group on a benzene ring. IUPAC keeps the traditional name.
CC(=O)c1ccccc1 | 1-phenylethan-1-one | 1-phenylethanone; phenylethanone; acetophenone; methyl phenyl ketone | | The parent chain is ethanone, two carbons with C=O on carbon 1. The phenyl group is on that carbon.
'''),
    'acids': ('Acids and esters', '''
OC=O | methanoic acid | formic acid | | One carbon with a COOH group gives "methanoic acid".
CC(=O)O | ethanoic acid | acetic acid | | Two carbons including the COOH carbon give "ethanoic acid".
CCC(=O)O | propanoic acid | propionic acid | | Three carbons including the COOH carbon, which is always carbon 1.
CCCC(=O)O | butanoic acid | butyric acid | | Four carbons including the COOH carbon, which is always carbon 1.
CC(C)C(=O)O | 2-methylpropanoic acid | methylpropanoic acid; isobutyric acid | | The COOH carbon is number 1, so the methyl group is on carbon 2.
CC(C)CC(=O)O | 3-methylbutanoic acid | | isovaleric acid | The COOH carbon is number 1, so the methyl group is on carbon 3.
CC(O)C(=O)O | 2-hydroxypropanoic acid | lactic acid | | COOH matters more than OH, so the OH is named as a hydroxy group on carbon 2.
C=CC(=O)O | prop-2-enoic acid | propenoic acid; acrylic acid | | The COOH carbon is number 1, so the double bond starts at carbon 2.
OC(=O)C(=O)O | ethanedioic acid | oxalic acid | | Two COOH groups joined together give "ethanedioic acid".
OC(=O)CC(=O)O | propanedioic acid | malonic acid | | Three carbons with a COOH at each end give "propanedioic acid".
OC(=O)CCC(=O)O | butanedioic acid | succinic acid | | Four carbons with a COOH at each end give "butanedioic acid".
O=C(O)c1ccccc1 | benzoic acid | benzenecarboxylic acid | | A COOH group on a benzene ring. IUPAC keeps the traditional name.
COC=O | methyl methanoate | methyl formate | | Methyl is on the single-bonded oxygen. The C=O side has one carbon, giving methanoate.
CCOC=O | ethyl methanoate | ethyl formate | | Ethyl is on the single-bonded oxygen. The C=O side has one carbon, giving methanoate.
COC(C)=O | methyl ethanoate | methyl acetate | | Methyl is on the single-bonded oxygen. The C=O side has two carbons, giving ethanoate.
CCOC(C)=O | ethyl ethanoate | ethyl acetate | | Ethyl is on the single-bonded oxygen. The C=O side has two carbons, giving ethanoate.
CCCOC(C)=O | propyl ethanoate | propyl acetate | n-propyl acetate | Propyl is on the single-bonded oxygen. The C=O side has two carbons, giving ethanoate.
CC(=O)OC(C)C | propan-2-yl ethanoate | propan-2-yl acetate; isopropyl acetate; isopropyl ethanoate; 1-methylethyl ethanoate | | The group on the oxygen is attached by its middle carbon, so it is propan-2-yl.
CCC(=O)OC | methyl propanoate | methyl propionate | | Methyl is on the single-bonded oxygen. The C=O side has three carbons, giving propanoate.
CCOC(=O)CC | ethyl propanoate | ethyl propionate | | Ethyl is on the single-bonded oxygen. The C=O side has three carbons, giving propanoate.
COC(=O)c1ccccc1 | methyl benzoate | | | Methyl is on the single-bonded oxygen. The C=O side comes from benzoic acid, giving benzoate.
'''),
    'amines': ('Amines and amides', '''
CN | methanamine | methylamine | | One carbon with an NH2 group: "methan" and "amine".
CCN | ethanamine | ethylamine; ethan-1-amine | | Two carbons with an NH2 group: "ethan" and "amine".
CCCN | propan-1-amine | propylamine | n-propylamine | Three carbons with the NH2 group on carbon 1.
CC(C)N | propan-2-amine | propan-2-ylamine; isopropylamine | | Three carbons with the NH2 group on carbon 2.
CCCCN | butan-1-amine | butylamine | n-butylamine | Four carbons with the NH2 group on carbon 1.
CCC(C)N | butan-2-amine | sec-butylamine | | Four carbons. Number from the end that gives the NH2 group 2, not 3.
NCCN | ethane-1,2-diamine | ethylenediamine | | Two NH2 groups give "diamine", on carbons 1 and 2.
CNC | N-methylmethanamine | dimethylamine | | One methyl is the parent, methanamine. N shows that the other methyl is on the nitrogen.
CCNC | N-methylethanamine | ethyl(methyl)amine; N-methylethan-1-amine | methylethylamine | The longer chain is the parent, ethanamine. N shows that the methyl is on the nitrogen.
CCNCC | N-ethylethanamine | diethylamine; N-ethylethan-1-amine | | One ethyl is the parent, ethanamine. N shows that the other ethyl is on the nitrogen.
CN(C)C | N,N-dimethylmethanamine | trimethylamine | | One methyl is the parent. The other two are on the nitrogen, so N is written twice.
CCN(CC)CC | N,N-diethylethanamine | triethylamine; N,N-diethylethan-1-amine | | One ethyl is the parent. The other two are on the nitrogen, so N is written twice.
NC1CCCCC1 | cyclohexanamine | cyclohexylamine; cyclohexan-1-amine | | A six-carbon ring with an NH2 group. No number is needed for one group.
Nc1ccccc1 | aniline | benzenamine; phenylamine | aminobenzene | An NH2 group on a benzene ring. IUPAC keeps the traditional name.
Cc1ccc(N)cc1 | 4-methylaniline | 4-methylbenzenamine | p-toluidine; 4-aminotoluene; para-toluidine | Aniline is the parent. The NH2 carbon is number 1, so the methyl group is on carbon 4.
NCc1ccccc1 | phenylmethanamine | benzylamine; 1-phenylmethanamine | | The NH2 is on a one-carbon chain (methanamine), which carries a phenyl group.
NC=O | methanamide | formamide | | One carbon that is part of a CONH2 group gives "methanamide".
CC(N)=O | ethanamide | acetamide | | Two carbons including the CONH2 carbon give "ethanamide".
CCC(N)=O | propanamide | propionamide | | Three carbons including the CONH2 carbon give "propanamide".
CNC(C)=O | N-methylethanamide | N-methylacetamide | | Ethanamide is the parent. N shows that the methyl is on the nitrogen.
CN(C)C=O | N,N-dimethylmethanamide | N,N-dimethylformamide | dimethylformamide; dmf | Methanamide is the parent. Both methyl groups are on the nitrogen, so N is written twice.
NC(=O)c1ccccc1 | benzamide | benzenecarboxamide | | A CONH2 group on a benzene ring. The name comes from benzoic acid.
'''),
    'halides': ('Halides', '''
CCl | chloromethane | methyl chloride | | One carbon with one chlorine: "chloro" and "methane".
CI | iodomethane | methyl iodide | | One carbon with one iodine: "iodo" and "methane".
ClCCl | dichloromethane | methylene chloride; methylene dichloride | dcm | One carbon with two chlorines. They can only be on that carbon, so no numbers are needed.
ClC(Cl)Cl | trichloromethane | chloroform | | One carbon with three chlorines gives "trichloromethane".
ClC(Cl)(Cl)Cl | tetrachloromethane | carbon tetrachloride | | One carbon with four chlorines gives "tetrachloromethane".
CCBr | bromoethane | ethyl bromide; 1-bromoethane | | Two carbons with one bromine. Both ends are the same, so no number is needed.
CCCCl | 1-chloropropane | propyl chloride | n-propyl chloride | Three carbons with chlorine on carbon 1.
CC(C)Cl | 2-chloropropane | isopropyl chloride; propan-2-yl chloride | | Three carbons with chlorine on carbon 2.
CCCCBr | 1-bromobutane | butyl bromide | n-butyl bromide | Four carbons with bromine on carbon 1.
CCC(C)Br | 2-bromobutane | sec-butyl bromide; butan-2-yl bromide | | Four carbons. Number from the end that gives bromine 2, not 3.
CC(C)CBr | 1-bromo-2-methylpropane | isobutyl bromide; 2-methylpropyl bromide | | Bromine is on carbon 1 and the methyl group on carbon 2. Bromo comes before methyl in the alphabet.
CC(C)(C)Br | 2-bromo-2-methylpropane | tert-butyl bromide | | Bromine and the methyl group are both on carbon 2 of a three-carbon chain.
CC(C)(C)Cl | 2-chloro-2-methylpropane | tert-butyl chloride | | Chlorine and the methyl group are both on carbon 2 of a three-carbon chain.
ClCCCl | 1,2-dichloroethane | | ethylene dichloride; ethylene chloride | Two chlorines on different carbons, 1 and 2.
CC(Cl)Cl | 1,1-dichloroethane | | ethylidene chloride | Two chlorines on the same carbon, so the 1 is written twice.
C=CCl | chloroethene | vinyl chloride; 1-chloroethene; chloroethylene | | Two carbons with a double bond and one chlorine.
C=CCCl | 3-chloroprop-1-ene | 3-chloropropene; allyl chloride | | The double bond gets the lowest number, 1, which puts chlorine on carbon 3.
Cl/C=C/Cl | (E)-1,2-dichloroethene | trans-1,2-dichloroethene | trans-1,2-dichloroethylene | One chlorine on each carbon, on opposite sides of the double bond, which is E.
Cl/C=C\\Cl | (Z)-1,2-dichloroethene | cis-1,2-dichloroethene | cis-1,2-dichloroethylene | One chlorine on each carbon, on the same side of the double bond, which is Z.
BrC1CCCCC1 | bromocyclohexane | 1-bromocyclohexane; cyclohexyl bromide | | A six-carbon ring with one bromine. One group on a ring needs no number.
'''),
    'aromatics': ('Aromatics', '''
c1ccccc1 | benzene | | | The six-carbon aromatic ring. IUPAC keeps the traditional name.
Cc1ccccc1 | toluene | methylbenzene | | A methyl group on a benzene ring. IUPAC keeps the traditional name.
CCc1ccccc1 | ethylbenzene | | phenylethane | An ethyl group on a benzene ring. One group needs no number.
CC(C)c1ccccc1 | (propan-2-yl)benzene | cumene; isopropylbenzene; (1-methylethyl)benzene; 2-phenylpropane | | The three-carbon group is attached by its middle carbon, so it is propan-2-yl.
C=Cc1ccccc1 | ethenylbenzene | styrene; vinylbenzene | phenylethene | A two-carbon group with a double bond (ethenyl) on a benzene ring.
Cc1ccccc1C | 1,2-dimethylbenzene | 1,2-xylene; o-xylene | ortho-xylene | Two methyl groups on neighbouring ring carbons, 1 and 2.
Cc1cccc(C)c1 | 1,3-dimethylbenzene | 1,3-xylene; m-xylene | meta-xylene | Two methyl groups with one ring carbon between them, on 1 and 3.
Cc1ccc(C)cc1 | 1,4-dimethylbenzene | 1,4-xylene; p-xylene | para-xylene | Two methyl groups on opposite sides of the ring, on 1 and 4.
Cc1cc(C)cc(C)c1 | 1,3,5-trimethylbenzene | mesitylene | | Three methyl groups spread evenly around the ring, on 1, 3 and 5.
Oc1ccccc1 | phenol | benzenol | hydroxybenzene; carbolic acid | An OH group on a benzene ring. IUPAC keeps the traditional name.
Cc1ccccc1O | 2-methylphenol | | o-cresol; ortho-cresol; 2-hydroxytoluene | Phenol is the parent. The OH carbon is number 1, so the methyl group is on carbon 2.
Cc1cccc(O)c1 | 3-methylphenol | | m-cresol; meta-cresol; 3-hydroxytoluene | Phenol is the parent. The OH carbon is number 1, so the methyl group is on carbon 3.
Cc1ccc(O)cc1 | 4-methylphenol | | p-cresol; para-cresol; 4-hydroxytoluene | Phenol is the parent. The OH carbon is number 1, so the methyl group is on carbon 4.
COc1ccccc1 | methoxybenzene | anisole; methyl phenyl ether | | A methoxy group (OCH3) on a benzene ring.
O=[N+]([O-])c1ccccc1 | nitrobenzene | | | A nitro group (NO2) on a benzene ring.
Clc1ccccc1 | chlorobenzene | | phenyl chloride | One chlorine on a benzene ring. One group needs no number.
Brc1ccccc1 | bromobenzene | | phenyl bromide | One bromine on a benzene ring. One group needs no number.
Clc1ccccc1Cl | 1,2-dichlorobenzene | | o-dichlorobenzene; ortho-dichlorobenzene | Two chlorines on neighbouring ring carbons, 1 and 2.
Clc1cccc(Cl)c1 | 1,3-dichlorobenzene | | m-dichlorobenzene; meta-dichlorobenzene | Two chlorines with one ring carbon between them, on 1 and 3.
Clc1ccc(Cl)cc1 | 1,4-dichlorobenzene | | p-dichlorobenzene; para-dichlorobenzene | Two chlorines on opposite sides of the ring, on 1 and 4.
Cc1ccc([N+](=O)[O-])cc1 | 1-methyl-4-nitrobenzene | 4-nitrotoluene | p-nitrotoluene; para-nitrotoluene | The groups are on opposite sides of the ring. Methyl comes before nitro in the alphabet, so it gets number 1.
O=C(O)c1ccccc1O | 2-hydroxybenzoic acid | | salicylic acid | Benzoic acid is the parent. The ring carbon that holds the COOH is number 1, so the OH is on carbon 2.
c1ccc2ccccc2c1 | naphthalene | | | Two benzene rings that share one side. IUPAC keeps the traditional name.
'''),
}


def _read(lines: str) -> tuple[Compound, ...]:
    found = []
    for line in lines.strip().splitlines():
        smiles, name, also, common, reason = (part.strip() for part in line.split('|', 4))
        found.append(Compound(smiles, name, _names(also), _names(common), reason))
    return tuple(found)


def _names(text: str) -> tuple[str, ...]:
    return tuple(name.strip() for name in text.split(';') if name.strip())


GROUPS = {key: (label, _read(lines)) for key, (label, lines) in _BANK.items()}
ALL = 'all'
TOPIC = 'IUPAC naming'  # StudyWindow.tsx looks for this to send Progress back to this quiz

# --- Checking a typed name ---------------------------------------------------

_PARENT = r'(?:cyclo)?(?:meth|eth|prop|but|pent|hex|hept|oct|non|dec)'
_OLD_ORDER = re.compile(rf'^(.*?)({_PARENT}(?:ane?|a)?)-(\d[\d,]*)-((?:di|tri)?(?:ene?|yne?|ol|one|amine))$')
_STEREO = re.compile(r'^\(?(?:e|z|cis|trans)\)?-', re.I)


def _key(name: str) -> str:
    """One spelling for a name. Spaces, hyphens, brackets and capitals never change which compound it is."""
    return re.sub(r"[\s\-‐‑‒–—−()\[\]]", '', name.lower().replace('’', "'"))


def _older(name: str) -> str | None:
    """The older place for the number, which is still taught: propan-2-ol -> 2-propanol."""
    found = _OLD_ORDER.match(name)
    if not found:
        return None
    before, parent, number, ending = found.groups()
    return f"{before}{'-' if before and not before.endswith('-') else ''}{number}-{parent}{ending}"


def accepted(compound: Compound) -> list[str]:
    names = [compound.name, *compound.also]
    return [*names, *(old for old in map(_older, names) if old)]


def check_name(compound: Compound, typed: str) -> tuple[bool, str]:
    """Whether a typed name is right, and a hint about a near miss."""
    given, names = _key(typed), accepted(compound)
    if given in map(_key, names):
        return True, ''
    if given in map(_key, compound.common):
        return False, 'That is an everyday name for this compound. This quiz asks for the IUPAC name.'
    stereo = [name for name in names if _STEREO.match(name)]
    if stereo and given in (_key(_STEREO.sub('', name)) for name in stereo):
        return False, 'The rest is right. Start with (E) or (Z) to say which side the groups are on.'
    words = lambda key: re.sub(r'[\d,]', '', key)
    if words(given) and words(given) in (words(_key(name)) for name in names):
        return False, 'The words are right. Check the numbers.' if re.search(r'\d', given) else 'The words are right, but a number is missing.'
    plain = _key(_STEREO.sub('', typed.strip()))
    if stereo and plain in (_key(_STEREO.sub('', name)) for name in stereo):
        return False, 'The rest is right. Check which side the groups are on.'
    return False, ''


# --- Making a quiz -----------------------------------------------------------

def _size(smiles: str) -> int:
    return len(re.findall(r'Cl|Br|[A-Zcno]', smiles))


def _choices(compound: Compound, group: str, rng: random.Random) -> list[Compound]:
    """The compound and three others of its kind that are close to it in size, in random order."""
    others = [item for item in GROUPS[group][1] if item is not compound]
    rng.shuffle(others)
    others.sort(key=lambda item: abs(_size(item.smiles) - _size(compound.smiles)))
    options = [compound, *rng.sample(others[:6], 3)]
    rng.shuffle(options)
    return options


def draw_structures(smiles: list[str]) -> list[dict[str, str]]:
    """Runs in the chemistry worker."""
    from .chemistry import draw, formula_text, molecule
    drawn = []
    for item in smiles:
        mol, formula = molecule(item)
        drawn.append({'svg': draw(mol), 'formula': formula_text(formula)})
    return drawn


async def _draw_here(operation: str, payload: Any) -> Any:
    return draw_structures(payload)


class StartRequest(BaseModel):
    group: str = Field(max_length=40)
    count: Literal[5, 10, 15] = 5
    style: Literal['choose', 'type'] = 'choose'


class AnswerRequest(BaseModel):
    question_id: str = Field(max_length=40)
    selected_index: int | None = Field(default=None, ge=0, le=3)
    answer: str | None = Field(default=None, max_length=200)


MAX_OPEN = 20


def create_naming_router(get_store: Callable[[], Any], run: Callable[[str, Any], Awaitable[Any]] = _draw_here) -> APIRouter:
    router = APIRouter(prefix='/study/naming', tags=['study'])
    # Open quizzes by account folder. They live only in memory: a quiz left half done is simply dropped.
    open_quizzes: dict[str, OrderedDict[str, dict[str, Any]]] = {}

    def mine() -> OrderedDict[str, dict[str, Any]]:
        return open_quizzes.setdefault(str(get_store().directory), OrderedDict())

    def find(quiz_id: str) -> dict[str, Any]:
        quiz = mine().get(quiz_id)
        if not quiz:
            raise HTTPException(404, 'This quiz is no longer open. Start a new one.')
        return quiz

    @router.get('')
    async def groups():
        return {'groups': [{'id': key, 'label': label, 'count': len(items)} for key, (label, items) in GROUPS.items()]}

    @router.post('/start')
    async def start(payload: StartRequest):
        if payload.group != ALL and payload.group not in GROUPS:
            raise HTTPException(400, 'Choose a group of compounds.')
        db = account_db(get_store)
        rng = random.SystemRandom()
        pool = [(key, item) for key, (_, items) in GROUPS.items() if payload.group in (ALL, key) for item in items]
        picked = rng.sample(pool, min(payload.count, len(pool)))
        drawn = await run('study-draw', [item.smiles for _, item in picked])
        db()  # another person may have signed in while the structures were drawn
        questions, shown = {}, []
        for (key, item), picture in zip(picked, drawn, strict=True):
            question_id = uuid4().hex
            options = _choices(item, key, rng) if payload.style == 'choose' else None
            questions[question_id] = {'compound': item, 'options': options, 'result': None}
            shown.append({'id': question_id, **picture, 'options': options and [option.name for option in options]})
        label = 'All groups' if payload.group == ALL else GROUPS[payload.group][0]
        quiz_id = str(uuid4())
        quizzes = mine()
        quizzes[quiz_id] = {'label': label, 'group': payload.group, 'questions': questions, 'done': None}
        while len(quizzes) > MAX_OPEN:
            quizzes.popitem(last=False)
        return {'id': quiz_id, 'label': label, 'style': payload.style, 'questions': shown}

    @router.post('/{quiz_id}/answer')
    async def answer(quiz_id: str, payload: AnswerRequest):
        question = find(quiz_id)['questions'].get(payload.question_id)
        if not question:
            raise HTTPException(404, 'Question not found in this quiz.')
        if question['result']:
            return question['result']  # the first answer counts
        compound, options, note = question['compound'], question['options'], ''
        if options:
            if payload.selected_index is None:
                raise HTTPException(400, 'Choose one of the names.')
            correct = options[payload.selected_index] is compound
        else:
            if not (payload.answer or '').strip():
                raise HTTPException(400, 'Type a name first.')
            correct, note = check_name(compound, payload.answer)
        question['result'] = {
            'question_id': payload.question_id, 'correct': correct, 'answer': compound.name,
            'correct_index': options.index(compound) if options else None,
            'also': list(compound.also), 'common': list(compound.common), 'reason': compound.reason, 'note': note,
        }
        return question['result']

    @router.post('/{quiz_id}/complete')
    async def complete(quiz_id: str):
        quiz = find(quiz_id)
        if quiz['done']:
            return quiz['done']
        results = [question['result'] for question in quiz['questions'].values()]
        if not any(results):
            raise HTTPException(400, 'Answer at least one question first.')
        total, correct = len(results), sum(1 for result in results if result and result['correct'])
        subject = 'all groups' if quiz['group'] == ALL else quiz['label'].lower()
        record_quiz_result(get_store().db, topic=f'{TOPIC}: {subject}', source='quiz', correct=correct, total=total,
                           details={'title': 'Diagram Quiz', 'group': quiz['group']})
        quiz['done'] = {'total': total, 'correct': correct, 'score': round(correct / total, 4)}
        return quiz['done']

    return router
