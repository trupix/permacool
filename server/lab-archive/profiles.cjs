'use strict';
const {createHash} = require('node:crypto');
const goldDrop = require('../telemetry-queue/golddrop-profile.cjs');

// An allowlisted location is NOT an enrollment. A private, explicit assignment
// with device, ownership dates and pinned destination is required as well.
const locations = Object.freeze({
  'site-golddrop': 'GoldDrop',
  'site-northwoods': 'Northwoods',
  'site-cannon-falls': 'Cannon Falls',
  'site-muhameds-los-angeles': 'MuhaMeds',
  'site-salinas': 'Salinas / Royle Oil',
  'site-baldwin-park': 'Baldwin Park',
  'site-louie-dtla': 'Louie DTLA'
});

function profileFor(row) {
  const {device_id:deviceId, site_id:siteId, folder_id:folderId} = row;
  if (!Object.hasOwn(locations,siteId) || !/^[\w-]{1,160}$/.test(deviceId) ||
      !/^[\w-]{1,200}$/.test(folderId) || typeof folderId !== 'string' || typeof deviceId !== 'string')
    throw Error('Unknown archive assignment');
  const first = deviceId === goldDrop.deviceId;
  if (first && siteId !== goldDrop.siteId) throw Error('GoldDrop ownership mismatch');
  const folderTag = first ? 'golddrop-v1' : 'lab-v1-' +
    createHash('sha256').update(JSON.stringify([siteId,deviceId])).digest('hex');
  return Object.freeze({siteId,deviceId,scope:deviceId,folderId,folderTag});
}

function checkStore(profile,store) {
  if (store?.id !== 'gdrive:'+profile.folderId) throw Error('Wrong archive destination');
}
module.exports = {locations,profileFor,checkStore};
