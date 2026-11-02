const https = require('https');
const fs = require('fs');

const cameras = [
  {route:'I-5',location:'Avenal',name:'FRE-5-AT RTE 269',slug:'fre5atrte269'},
  {route:'I-5',location:'Coalinga',name:'FRE-5-S/O RTE 198',slug:'fre5sorte198'},
  {route:'I-5',location:'Coalinga',name:'FRE-5-AT RTE 33/145 SEP',slug:'fre5atrte33145sep'},
  {route:'I-5',location:'Cantua Creek',name:'FRE-5-AT RTE 33',slug:'fre5atrte33'},
  {route:'I-5',location:'Cantua Creek',name:'FRE-5-AT KAMM AVE',slug:'fre5atkammave'},
  {route:'I-5',location:'Firebaugh',name:'FRE-5-AT MANNING AVE',slug:'fre5atmanningave'},
  {route:'I-5',location:'Firebaugh',name:'FRE-5-N/O PANOCHE ROAD',slug:'fre5nopanocheroad'},
  {route:'I-5',location:'Firebaugh',name:'FRE-5-SHIELDS AVE',slug:'fre5shieldsave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT RTE 99 IC',slug:'fre41atrte99ic'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT TULARE AVE',slug:'fre41attulareave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-JNO RTE 180',slug:'fre41jnorte180'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT MCKINLEY AVE',slug:'fre41atmckinleyave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT SHIELDS AVE',slug:'fre41atshieldsave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT ASHLAN AVE',slug:'fre41atashlanave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT BULLARD AVE',slug:'fre41atbullardave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT HERNDON AVE',slug:'fre41atherndonave'},
  {route:'SR-41',location:'Fresno',name:'FRE-41-AT FRIANT RD',slug:'fre41atfriantrd'},
  {route:'SR-99',location:'Goshen',name:'TUL-99-JNO RTE 198',slug:'tul99jnorte198'},
  {route:'SR-99',location:'Kingsburg',name:'FRE-99-AT RTE 201',slug:'fre99atrte201'},
  {route:'SR-99',location:'Kingsburg',name:'FRE-99-S/O BETHEL AVE',slug:'fre99sobethelave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-N/O BETHEL AVE',slug:'fre99nobethelave'},
  {route:'SR-99',location:'Selma',name:'FRE-99-S/O MT VIEW AVE',slug:'fre99somtviewave'},
  {route:'SR-99',location:'Selma',name:'FRE-99-N/O MT VIEW AVE',slug:'fre99nomtviewave'},
  {route:'SR-99',location:'Selma',name:'FRE-99-S/O MANNING AVE',slug:'fre99somanningave'},
  {route:'SR-99',location:'Fowler',name:'FRE-99-N/O MANNING AVE',slug:'fre99nomanningave'},
  {route:'SR-99',location:'Fowler',name:'FRE-99-S/O MERCED ST',slug:'fre99somercedst'},
  {route:'SR-99',location:'Fowler',name:'FRE-99-AT CLOVIS AVE',slug:'fre99atclovisave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT CHESTNUT AVE',slug:'fre99atchestnutave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT JENSEN AVE',slug:'fre99atjensenave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT BELMONT AVE',slug:'fre99atbelmontave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT CLINTON AVE',slug:'fre99atclintonave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT SHIELDS AVE',slug:'fre99atshieldsave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT ASHLAN AVE',slug:'fre99atashlanave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT SHAW AVE',slug:'fre99atshawave'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT VETERANS BLVD',slug:'fre99atveteransblvd'},
  {route:'SR-99',location:'Fresno',name:'FRE-99-AT HERNDON AVE',slug:'fre99atherndonave'},
  {route:'SR-145',location:'Kerman',name:'FRE-145-AT JENSEN AVE',slug:'fre145atjensenave'},
  {route:'SR-168',location:'Fresno',name:'FRE-168-AT FLORADORA AVE',slug:'fre168atfloradoraave'},
  {route:'SR-168',location:'Fresno',name:'FRE-168-AT SHIELDS AVE',slug:'fre168atshieldsave'},
  {route:'SR-168',location:'Fresno',name:'FRE-168-AT ASHLAN AVE',slug:'fre168atashlanave'},
  {route:'SR-168',location:'Fresno',name:'FRE-168-AT SHAW AVE',slug:'fre168atshawave'},
  {route:'SR-168',location:'Clovis',name:'FRE-168-AT BULLARD AVE',slug:'fre168atbullardave'},
  {route:'SR-168',location:'Clovis',name:'FRE-168-AT HERNDON AVE',slug:'fre168atherndonave'},
  {route:'SR-168',location:'Clovis',name:'FRE-168-AT FOWLER AVE',slug:'fre168atfowlerave'},
  {route:'SR-168',location:'Clovis',name:'FRE-168-AT TEMPERANCE AVE',slug:'fre168attemperanceave'},
  {route:'SR-168',location:'Prather',name:'FRE-168-AT PRATHER ROUNDABOUT',slug:'fre168atpratherroundabout'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT BRAWLEY AVE',slug:'fre180atbrawleyave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-JWO RTE 99',slug:'fre180jworte99'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-JEO RTE 99',slug:'fre180jeorte99'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-JWO RTE 41',slug:'fre180jworte41'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-JEO 1ST ST',slug:'fre180jeo1stst'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-WB 168 TO WB 180 RAMP',slug:'fre180wb168towb180ramp'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-JWO CEDAR AVE',slug:'fre180jwocedarave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT RTE 168',slug:'fre180atrte168'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT CHESTNUT AVE',slug:'fre180atchestnutave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT PEACH AVE',slug:'fre180atpeachave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT CLOVIS AVE',slug:'fre180atclovisave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT FOWLER AVE',slug:'fre180atfowlerave'},
  {route:'SR-180',location:'Fresno',name:'FRE-180-AT TEMPERANCE AVE',slug:'fre180attemperanceave'},
  {route:'SR-180',location:'Sanger',name:'FRE-180-AT ACADEMY AVE',slug:'fre180atacademyave'},
  {route:'SR-180',location:'Sanger',name:'FRE-180-AT OLIVER AVE',slug:'fre180atoliverave'},
  {route:'SR-180',location:'Sanger',name:'FRE-180-AT REED AVE',slug:'fre180atreedave'},
  {route:'SR-198',location:'Coalinga',name:'FRE-198-AT RTE 5',slug:'fre198atrte5'}
];

function fetchPage(slug) {
  return new Promise((resolve) => {
    const url = 'https://cwwp2.dot.ca.gov/vm/loc/d6/' + slug + '.htm';
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, res => {
      let html = '';
      res.on('data', d => html += d);
      res.on('end', () => {
        const m = html.match(/var videoStreamURL="([^"]+)"/);
        resolve(m ? m[1] : null);
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
  });
}

async function run() {
  const results = [];
  for (const cam of cameras) {
    const streamUrl = await fetchPage(cam.slug);
    const thumbUrl = 'https://cwwp2.dot.ca.gov/data/d6/cctv/image/' + cam.slug + '/' + cam.slug + '.jpg';
    results.push({ ...cam, stream_url: streamUrl, thumb_url: thumbUrl });
    process.stdout.write(streamUrl ? '.' : 'x');
  }
  console.log('\nDone: ' + results.filter(r => r.stream_url).length + '/' + results.length);
  fs.writeFileSync('fresno-cameras-raw.json', JSON.stringify(results, null, 2));
}

run().catch(console.error);
